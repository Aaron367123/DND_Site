// ============================================================
// PARTY PANEL
// ============================================================
const PARTY_ICONS=['⚔','🗡','🏹','🪄','🔮','🛡','🪓','👊','🌿','🎵','🔥','❄️','⚡','☀','🌙','💀','🐉','🦅','🐺','🌊','📿','🏺','🎭','🌟','💎','🩸','🦴','🌀','👁','🗝'];

registerPanel('party',{
  title:'Party Tracker',icon:'♥',
  _pickerOpen:null, // idx of card with open icon picker
  // UI-only state (not synced) keyed by character id.
  // Last heal/damage amount + type, PER character id. Panel-scoping these (one
  // value for the whole panel) bled the type between PCs — set "fire" on one
  // card and every other card's quick-damage defaulted to fire, silently
  // applying the wrong resist/vuln math. Keyed by id, each card remembers its
  // own. (Combat keeps its panel-scoped versions on purpose — group rows
  // inherit the type there.)
  _lastDmgType:{},
  _lastDmgAmount:{},
  mount(body){
    this._body=body;
    // Body-level click listener for the "click outside to close the icon
    // picker" affordance. Attached ONCE per mount instead of inside _wire()
    // — _wire runs on every _render(), so attaching there leaked a new
    // listener per interaction (eventually thousands per session, each
    // running the picker-close check on every click). The handler closes
    // over `this`, not the picker state, so it reads the current value.
    if (!this._bodyClickHandler){
      this._bodyClickHandler = (e) => {
        // [data-act] dispatch is delegated here too — the body element
        // survives _render() (innerHTML only swaps its children), so one
        // listener replaces re-attaching every card's action buttons on
        // every render. Actions swallow the click (same net effect as the
        // old per-element stopPropagation), so an action click never falls
        // through to the picker-close branch below.
        const actEl = e.target.closest('[data-act]');
        if (actEl && this._body && this._body.contains(actEl)){
          this._onAction(actEl, e);
          return;
        }
        // Form fields kept their clicks to themselves before (per-element
        // stopPropagation) — preserve that: never treat them as "outside".
        if (e.target.matches('input,select,textarea')) return;
        if (this._pickerOpen !== null){
          this._pickerOpen = null;
          this._render();
        }
      };
      body.addEventListener('click', this._bodyClickHandler);
    }
    // The compact switch is in the panel's own header row now (_renderHead).
    body.closest('.window')?.querySelector('.window-actions [data-party-compact]')?.remove();
    this._render();
  },
  // One click between full cards and the one-row-per-character glance, in
  // the title bar. It lived only in the ⋯ menu, where nobody found it, and
  // the full cards show three characters of five in a default-sized panel.
  // Only in a real window: the player app mounts this panel bare.
  unmount(){
    if (this._body && this._bodyClickHandler){
      this._body.removeEventListener('click', this._bodyClickHandler);
    }
    this._bodyClickHandler = null;
    this._body = null;
  },
  // Items added to the window's ⋯ menu. Evaluated each time the menu opens
  // so labels/visibility can react to current party state.
  // One way in to a new party member, three ways to make one. They were
  // three separate menu entries in two places: Build here, Import PDF here,
  // and a blank "+ Add Member" inside Manage Party.
  //   opts.foe — a rival (Manage Party's "+ Add Rival"): blank or a PDF only,
  //              the builder makes player characters.
  _addCharacter(opts){
    opts = opts || {};
    document.getElementById('add-char-back')?.remove();
    const back = document.createElement('div');
    back.className = 'modal-backdrop'; back.id = 'add-char-back';
    const opt = (k, icon, title, sub) => '<button class="add-char-opt" data-add="' + k + '"><span class="add-char-i">' + icon + '</span>'
      + '<span><b>' + title + '</b><span>' + sub + '</span></span></button>';
    back.innerHTML = '<div class="modal add-char" role="dialog" aria-modal="true" aria-label="Add a character">'
      + '<h3>' + (opts.foe ? 'Add a rival' : 'Add a character') + '</h3>'
      + (opts.foe ? '' : opt('build', '🧙', 'Build one', 'Step by step or a quick build, as on D&D Beyond — the sheet fills itself in'))
      + opt('pdf', '📄', 'Import a D&D Beyond PDF', 'Read a character sheet exported from D&D Beyond')
      + opt('blank', '✎', 'Start blank', 'An empty card to fill in by hand')
      + '<div class="modal-actions"><button class="btn" data-add="cancel">Cancel</button></div></div>';
    document.body.appendChild(back);
    const close = () => back.remove();
    back.addEventListener('mousedown', e => { if (e.target === back) close(); });
    back.addEventListener('click', e => {
      const b = e.target.closest('[data-add]'); if (!b) return;
      const k = b.dataset.add; close();
      if (k === 'build' && typeof openCharBuilder === 'function') openCharBuilder({ welcome: true });
      else if (k === 'pdf') this._importPdf();
      else if (k === 'blank'){ this._addBlank(!!opts.foe); if (opts.fromManage) this._openManageParty(); }
      else if (k === 'cancel' && opts.fromManage) this._openManageParty();
    });
  },
  // One record shape for party members and rivals, so everything downstream
  // — the sheet, the PDF import, the Turn View, the activatable features —
  // works on a rival without knowing it is one.
  _addBlank(foe){
    state.party.push({ id: uid(), name: foe ? 'New Rival' : 'New Character',
      cls: 'fighter', icon: foe ? '☠' : '⚔', hp: 30, hpMax: 30, ac: 14, init: 0, spd: 30, pp: 10,
      inspiration: false, resources: [], ...(foe ? { foe: true } : {}) });
    save(); this._render();
    if (typeof showToast === 'function') showToast((foe ? 'Rival' : 'Character') + ' added — open Manage Party to fill it in');
  },

  // What you reach for every session sits in a header row: add a character,
  // rest the party, ask the players to roll, and the compact switch. Adding
  // and the rests were only in the ⋯ menu, and the compact switch was a bare
  // ▦ in the title bar beside a menu entry that did the same thing.
  _renderHead(){
    if (document.body.classList.contains('player-mode')) return '';
    const compact = !!(state.settings && state.settings.partyCompact);
    const has = state.party.some(p => !p.foe);
    return '<div class="party-head">'
      + '<button class="btn small" data-act="party-add" title="Build one, import a character-sheet PDF, or start blank"><span class="party-add-plus">+</span> Add character</button>'
      + (has ? '<button class="btn small" data-act="party-rest" title="Short rest (players spend hit dice on their phones) or long rest">' + ICO('i-clock') + ' Rest ▾</button>' : '')
      + (has ? '<button class="btn small" data-act="party-ask" title="Ask the players to roll — initiative, a save or a check — on their phones">' + ICO('i-phone') + ' Ask to roll</button>' : '')
      + '<span style="flex:1"></span>'
      + '<button class="btn small party-compact-btn' + (compact ? ' active' : '') + '" data-act="party-compact" data-party-compact="1" aria-pressed="' + compact + '"'
      +   ' title="' + (compact ? 'Show full character cards' : 'Compact: one row per character') + '">' + (compact ? '▤' : '▦') + '<span class="pc-word"> Compact</span></button>'
      + '</div>';
  },
  _openRestMenu(anchor){
    const r = anchor.getBoundingClientRect();
    if (typeof showContextMenu !== 'function') return;
    showContextMenu(r.left, r.bottom + 4, [
      { label: 'Short rest — players spend hit dice', onClick: () => this._shortRestAll() },
      { label: 'Long rest — everyone recovers', onClick: () => this._longRestAll() },
    ]);
  },

  // The ⋯ menu keeps what is not for every session.
  menuItems(){
    const items = [{ label:'Manage Party', icon:'i-user', run: () => this._openManageParty() }];
    if (state.party.length) items.push({ label:'Party Skills', icon:'i-check', run: () => this._openPartySkills() });
    // Experience for everyone levelled by XP, split evenly (D&D Beyond's
    // party XP).
    if (state.party.some(c => c.build && c.build.advancement === 'xp')) items.push({ label:'Award XP…', icon:'i-star', run: () => this._awardXp() });
    // Milestone levelling: the DM says the party has levelled; each player
    // gets the Level up button on their own sheet.
    if (state.party.some(c => (c.build || c.cls) && !c.foe && (c.level || 1) < 20)) items.push({ label:'Level up the party…', icon:'i-up', run: () => this._grantLevel() });
    // Heroes of Faerûn's Circle Magic, for the table that uses it: offered
    // once someone in the party could lead a Circle spell.
    const circleOn = typeof sktCircleMagicOn === 'function' && sktCircleMagicOn();
    if (circleOn || state.party.some(c => ((c.sheet || {}).activations || []).some(a => a && a.feature === 'Circle Magic'))){
      items.push({ label: 'Circle Magic (Heroes of Faerûn): ' + (circleOn ? 'on — turn off' : 'off — turn on'), icon: 'i-sparkle', run: () => {
        sktSetRule('circleMagic', !circleOn); this._render();
        showToast('Circle Magic ' + (circleOn ? 'off: the Circle spell actions are hidden from the sheets' : 'on: spellcasters’ sheets show the Circle spell actions'));
      } });
    }
    // Ammunition: counted for everyone, or for no one.
    if (state.party.some(c => ((c.sheet || {}).attacks || []).some(a => (a.props || []).includes('A')))){
      const ammoOn = typeof sktAmmoOn !== 'function' || sktAmmoOn();
      items.push({ label: 'Ranged attacks use ammunition: ' + (ammoOn ? 'on — turn off' : 'off — turn on'), icon: 'i-target', run: () => {
        sktSetRule('ammo', !ammoOn); this._render();
        showToast(ammoOn ? 'Ammunition off: ranged attacks no longer take arrows or bolts from anyone’s inventory' : 'Ammunition on: each ranged attack takes a piece from the inventory');
      } });
    }
    // A character exported from this or another campaign.
    if (typeof sktImportCharacter === 'function') items.push({ label:'Import a character…', icon:'i-upload', run: () => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
      inp.addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) return;
        try { const rec = sktImportCharacter(await f.text()); showToast(rec.name + ' joined the party'); }
        catch(err){ showToast(err.message); }
      });
      inp.click();
    } });
    return items;
  },

  _awardXp(){
    const who = state.party.filter(c => c.build && c.build.advancement === 'xp' && sktWithParty(c));
    if (!who.length) return;
    showModal('Award XP', [{ id: 'xp', label: 'Experience to share among ' + who.map(c => esc(c.name)).join(', '), type: 'number', min: 0, placeholder: '450' }], 'Award').then(r => {
      const n = Math.max(0, parseInt(r && r.xp, 10) || 0); if (!n) return;
      const each = Math.floor(n / who.length);
      sktUndoable('Awarded ' + n + ' XP', () => {
        who.forEach(c => { c.xp = (+c.xp || 0) + each; });
        save(); this._render();
      });
      const ready = who.filter(c => (c.level || 1) < 20 && c.xp >= sktXpFor((c.level || 1) + 1));
      showToast(each + ' XP each' + (ready.length ? ' — ' + ready.map(c => c.name).join(', ') + ' can level up' : ''));
    });
  },

  // A new level for the party (milestone levelling). Nothing is levelled here:
  // each character gets levelTo, their sheet says the level is ready with a
  // Level up button, and the player makes the level's choices themselves.
  _grantLevel(){
    // (one brought in from a PDF too: its sheet says how. It was left out without a word)
    const who = state.party.filter(c => (c.build || c.cls) && !c.foe && (c.level || 1) < 20);
    if (!who.length) return;
    const top = Math.max(...who.map(c => c.level || 1)), low = Math.min(...who.map(c => c.level || 1));
    const opts = []; for (let n = low + 1; n <= Math.min(20, top + 1); n++){
      // (who that gives more than one level: Namroc, a level behind the rest,
      // was given two without a word)
      const more = who.map(c => ({ c, k: n - (c.level || 1) })).filter(x => x.k > 1);
      opts.push({ value: String(n), label: 'Level ' + n + (more.length ? ' (' + more.map(x => x.c.name.split(' ')[0] + ' gains ' + x.k).join(', ') + ')' : '') });
    }
    // Levels that differ: one each, keeping the gap, is the usual milestone.
    const uneven = top > low; if (uneven) opts.unshift({ value: 'each', label: 'One level each' });
    showModal('Level up the party', [{ id: 'lvl', label: uneven ? 'What they gain' : 'The party reaches', type: 'select', options: opts, value: uneven ? 'each' : String(Math.min(20, top + 1)) }], 'Level up').then(r => {
      if (r && r.lvl === 'each'){
        sktUndoable('A level for everyone in the party', () => { who.forEach(c => { c.levelTo = (c.level || 1) + 1; }); save(); this._render(); });
        showToast('A level is ready for ' + who.map(c => c.name.split(' ')[0] + ' (' + c.levelTo + ')').join(', ') + ': each levels up from their sheet');
        return;
      }
      const n = parseInt(r && r.lvl, 10); if (!n) return;
      const gets = who.filter(c => (c.level || 1) < n);
      if (!gets.length) return;
      sktUndoable('Party reaches level ' + n, () => {
        gets.forEach(c => { c.levelTo = n; });
        save(); this._render();
      });
      showToast('Level ' + n + ' is ready for ' + gets.map(c => c.name.split(' ')[0]).join(', ') + ': each levels up from their sheet');
    });
  },

  // Drop transient per-character UI state for PCs no longer in the party.
  // These maps are keyed by character id and were never cleaned on removal,
  // so a long session (or repeated add/remove) leaked entries — and a recycled
  // id could inherit a stale tab / roll history / damage type. Runs on every
  // render so it catches removals from any path (actions menu, Manage Party,
  // remote sync deletion).
  _pruneTransientState(){
    const live = new Set(state.party.map(p => p.id));
    ['_rollHistory','_lastRoll','_historyOpen','_resistancesOpen','_lastDmgType','_lastDmgAmount'].forEach(name => {
      const m = this[name];
      if (!m || typeof m !== 'object') return;
      for (const id in m){ if (!live.has(id)) delete m[id]; }
    });
  },

  _render(){
    const b=this._body;if(!b)return;
    this._announceRolls();
    this._pruneTransientState();
    const compact = !!(state.settings && state.settings.partyCompact);
    const gridCls = 'party-grid' + (compact ? ' compact' : '');
    // Apply the persisted card-width custom property on the panel body
    // so the grid's minmax() picks it up. Clamped to a sane range so the
    // user can't shrink cards to nothing or stretch them off-screen.
    const w = state.settings?.partyCardWidth;
    if (typeof w === 'number' && w > 0){
      // Wide clamp range — narrow enough for a "phone book" look, wide
      // enough to fill a single column on a big monitor. Drag updates this
      // live via the grip handler below.
      b.style.setProperty('--party-card-w', Math.max(140, Math.min(640, w)) + 'px');
    } else {
      b.style.removeProperty('--party-card-w');
    }
    b.innerHTML = this._renderHead() + ((!state.party.length && typeof sktAwaitingSync !== 'undefined' && sktAwaitingSync)
      ? emptyState({ icon: 'i-turn', title: 'Connecting to your table…', hint: 'The party appears here in a moment.' })
      : '<div class="'+gridCls+'">' + state.party.map((c,i)=>this._card(c,i)).join('') + '</div>');
    this._wire();
  },

  // HP bar visual: clamp 0–100% normally, but flag a "surplus" state when
  // current HP exceeds max (Aid spell, Heroes' Feast, temp HP added to total,
  // etc.) so the player sees they're over-cap. Surplus uses a cool-blue fill
  // so it's visually distinct from the green/yellow/red ladder of normal HP.
  _hpBarStyle(c){
    const lostPct = (typeof sktHpBarParts === 'function') ? sktHpBarParts(c).lostPct : 0;
    if (!(c.hpMax > 0)) return { pct:0, color:'var(--danger)', surplus:false, lostPct };
    if (c.hp > c.hpMax) return { pct:100, color:'#4a8ec9', surplus:true, lostPct:0 };
    // Colour from the maximum IN FORCE (full health under a drain is green);
    // width from the normal one, so the lost part shows beside it.
    const tier = Math.max(0, Math.min(100, (c.hp / c.hpMax) * 100));
    const pct = lostPct ? sktHpBarParts(c).pct : tier;
    const color = tier > 50 ? 'var(--success)' : tier > 25 ? 'var(--warning)' : 'var(--danger)';
    return { pct, color, surplus:false, lostPct };
  },

  _extrasRow(c, i){
    const list = c.extras || []; if (!list.length) return '';
    return '<div class="char-extras">' + list.map(x => '<button class="char-extra" data-act="open-extras" data-idx="' + i + '" title="' + esc(x.name) + ' — open Extras on the sheet">'
      + esc(x.name) + ' <span>' + (x.hp ?? 0) + '/' + (x.hpMax ?? 0) + '</span></button>').join('') + '</div>';
  },
  _card(c,i){
    const icon=sktPcIcon(c);
    const hp=this._hpBarStyle(c);
    const hpPct=hp.pct, hpColor=hp.color;
    const resources=c.resources||[];
    const pas = !c.foe && typeof sktPassive === 'function' ? sktPassive(c, 'perception') : null;
    const pasTip = pas ? this._passiveLines(c).join(' · ') : '';

    let resHtml='';
    if(resources.length){
      resHtml='<div class="resource-section"><div class="resource-section-head"><span>Resources</span></div>';
      resources.forEach((r,ri)=>{
        const pips=r.type==='pool'?r.max:1;
        let pipHtml='';
        // Compact "−/+ N of M" badge for large pools where 13+ pips would wrap
        // into multiple cramped rows. Click the number to step it up/down via
        // the same data-act='pip' handler with synthetic pi indices.
        if (pips > 12){
          pipHtml = '<div class="resource-pips compact">'
            + '<button class="pip-step" data-act="pip-step" data-idx="'+i+'" data-ri="'+ri+'" data-dir="-1" title="Spend one">−</button>'
            // (the number typed, too: Lay on Hands' 30, healing 10 was ten clicks)
            + '<input class="pip-count-n" type="number" min="0" max="'+pips+'" step="1" inputmode="numeric" value="'+(r.current||0)+'" data-idx="'+i+'" data-ri="'+ri+'" title="How many left — type it" aria-label="'+esc(sktResLabel(c, r.name))+' left">'
            + '<span class="pip-count">/ '+pips+'</span>'
            + '<button class="pip-step" data-act="pip-step" data-idx="'+i+'" data-ri="'+ri+'" data-dir="+1" title="Restore one">+</button>'
            + '</div>';
        } else {
          pipHtml = '<div class="resource-pips">';
          for(let p=0;p<pips;p++){
            pipHtml+='<div class="pip '+(p<r.current?'filled':'')+'" title="'+(p<r.current?'Used one? Click':'Got one back? Click')+'" data-act="pip" data-idx="'+i+'" data-ri="'+ri+'" data-pi="'+p+'"></div>';
          }
          pipHtml+='</div>';
        }
        resHtml+='<div class="resource-row">'
          +'<span class="resource-label" title="'+esc(sktResLabel(c, r.name))+'">'+esc(sktResLabel(c, r.name))+'</span>'
          +pipHtml
          +'</div>';
      });
      resHtml+='</div>';
    }
    // Spell slots, as the sheet keeps them — a caster's most-spent resource.
    // They went with the card's old Spells tab, and the tracker kept every
    // other pool; a DM checking who has a 3rd-level slot left had to open
    // each sheet.
    {
      const slots = (c.sheet && c.sheet.spellSlots) || {};
      const lvls = Object.keys(slots).map(Number).filter(l => l >= 1 && l <= 9 && (+(slots[l] || {}).total || 0) > 0).sort((a, b) => a - b);
      if (lvls.length){
        const ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
        resHtml += '<div class="resource-section slot-section"><div class="resource-section-head"><span>Spell slots</span></div>'
          + lvls.map(l => {
              const s = slots[l], t = +s.total || 0, left = Math.max(0, t - (+s.expended || 0));
              let pips = '';
              for (let p = 0; p < t; p++) pips += '<div class="pip slot ' + (p < left ? 'filled' : '') + '" data-act="slot" data-idx="' + i + '" data-lvl="' + l + '" data-pi="' + p + '" title="' + ORD[l] + '-level slot' + (s.pact ? ' (pact)' : '') + ' — ' + left + ' of ' + t + ' left"></div>';
              return '<div class="resource-row"><span class="resource-label">' + ORD[l] + sktSlotPactTag(s) + '</span><div class="resource-pips">' + pips + '</div></div>';
            }).join('')
          + '</div>';
      }
    }

    // Class/Race/Level subline. Falls back to c.sheet fields when the
    // top-level c.cls/race/level haven't been set (PDF imports populate the
    // sheet first; Manage Party fills the top-level fields). The line is
    // omitted entirely when no fields are known so the card stays clean.
    const sheet = c.sheet || {};
    const subRace = c.race || sheet.race || '';
    const subCls  = c.cls  || sheet.class || '';
    const subLvl  = c.level || sheet.level;
    const split   = Array.isArray(sheet.classLevels) && sheet.classLevels.length > 1 ? sheet.classLevels : null;
    // "Rogue (Soulknife) 6", as the sheet's header has it; the class is kept
    // lower-case on the record ("rogue 6" on the card).
    const capCls  = s => String(s || '').replace(/(^|[\s/(-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
    const subSub  = c.subclass || sheet.subclass || '';
    const clsLvl  = split ? split.map(p => capCls(p.cls) + ' ' + p.level).join(' / ')
                          : [capCls(subCls) + (subCls && subSub ? ' (' + subSub + ')' : ''), subLvl].filter(x => x != null && x !== '').join(' ');
    const sublineParts = [subRace, clsLvl].filter(Boolean);
    const sublineHtml = sublineParts.length
      ? '<div class="char-subline" title="' + esc(sublineParts.join(' · ')) + '">' + esc(sublineParts.join(' · ')) + '</div>'
      : '';
    // Active-turn highlight intentionally NOT applied to the party card —
    // the combat tracker is the canonical "whose turn is it" surface. The
    // party panel stays calm so a DM glancing at it during downtime doesn't
    // see flashing borders or a swelling avatar.
    // Already-in-combat check: drives the header button's affordance —
    // "+ ⚔" to add, or "in combat" pill to remove from combat with one click.
    const inCombat = !!(state.combatants && state.combatants.find(co => co.id === c.id));
    // Downed visual — PC at ≤0 HP gets a desaturated card + pulsing red bar
    // + a "Downed" badge so the DM glancing across a 5-card party can spot
    // who's in death-save territory without reading numbers.
    const downed = (c.hp != null) && c.hp <= 0;
    const raging = !!c.rage;
    const wildshaped = !!(c.wildshape && c.wildshape.name && !c.wildshape.tempModel);
    const classColor = this._classColor(c);
    return '<div class="char-card'+(c.away?' away':'')+(inCombat?' in-combat':'')+(downed?' downed':'')+(raging?' raging':'')+(wildshaped?' wildshaped':'')+'" data-cidx="'+i+'" draggable="true" title="Drag to Combat Tracker to add to combat" style="--class-color:'+classColor+'">'
      // Class-color accent stripe — purely decorative, set via CSS using the
      // --class-color custom property on the card root.
      +'<div class="char-class-stripe"></div>'
      // Resize grip — drag horizontally to change the minimum card width
      // for the WHOLE grid (party-wide setting, persisted). Hidden in
      // compact mode (where cards are already full-row).
      +'<div class="char-resize-grip" title="Drag to resize all character cards"></div>'
      // Header: icon + name + remove
      +'<div class="char-header" style="position:relative">'
        +'<button class="char-icon-btn" data-act="icon-btn" data-idx="'+i+'" title="Change icon">'+renderIcon(icon, c.name)+'</button>'
        +(this._pickerOpen===i?this._iconPicker(i):'')
        +'<div class="char-header-text">'
          +'<input class="char-name" value="'+esc(c.name)+'" data-field="name" data-idx="'+i+'" placeholder="Character name">'
          +sublineHtml
          // A level the DM gave that this character hasn't taken yet.
          +(c.away ? '<span class="char-away" title="Away from the party: left out of rests, roll requests and the party into a fight. The ⋯ menu brings them back">Away</span>' : '')
          +((c.level || 1) < 20 && +c.levelTo > (c.level || 1) ? '<span class="char-lvlready" title="Waiting for the player to level up from their sheet">Level ' + ((c.level || 1) + 1) + ' ready</span>' : '')
        +'</div>'
        // One-click toggle to add/remove this PC from the combat tracker —
        // drag-drop still works, this is the discoverable affordance for new
        // DMs (and saves a panel-switch when the combat tracker isn't open).
        // The buttons as one group, so on a narrow card they drop below the
        // name together instead of squeezing it to "Na…".
        +'<div class="char-header-btns">'
        // What the player still has to choose on their sheet (a spell, a
        // mastery, a leftover feat): their phone says so, this card didn't,
        // and the DM couldn't see who had something waiting. Beside Sheet,
        // where there's room: under the name it pushed the card down a row.
        +(!((c.level || 1) < 20 && +c.levelTo > (c.level || 1)) ? this._todoChip(c) : '')
        +'<button class="char-sheet-btn" data-act="open-sheet" data-idx="'+i+'" title="Open the full character sheet">Sheet</button>'
        +'<button class="char-combat-btn'+(inCombat?' in-combat':'')+'" data-act="toggle-combat" data-idx="'+i+'" title="'+(inCombat?'Remove from combat':'Add to combat')+'">'
          // (words: "+ ⚔" and "⚔ In" were a puzzle beside Sheet)
          +(inCombat?'In fight':'+ Fight')
        +'</button>'
        // ⋯ actions menu — consolidated menu of less-frequent actions
        // (combat toggle, rage/wild shape, hit die, inspiration, edit,
        // remove). Roll d20 also reachable in the actions menu now that
        // the dedicated 🎲 button has been removed.
        +'<button class="char-action-btn menu" data-act="actions-menu" data-idx="'+i+'" title="More actions — roll, combat toggle, hit die, inspiration, edit, remove">⋯</button>'
        +'</div>'
      +'</div>'
      // Status badges — concentration, rage, wildshape, inspiration — and
      // the player's latest roll, on one line that is there even when empty,
      // so the hit points start at the same height on every card in a row.
      + this._statusBadges(c, i, this._playerRollsHtml(c))
      // BIG HP block — large numeral, thick bar, color-coded by tier. The
      // current/max/temp inputs live UNDER the numeral as small fields so
      // the eye lands on the big number first. Heal/damage strip is below.
      // When the PC is wildshaped, this is labeled as the DRUID's true HP
      // (the beast HP shows in the wildshape overlay below). Damage from
      // the strip routes to the beast pool first; the druid HP only takes
      // damage after the beast form drops.
      +'<div class="char-hp-block'+(wildshaped?' has-wildshape':'')+'">'
        +(wildshaped?'<div class="char-hp-druid-label" title="Your druid form\'s true HP — damage from the strip drains the beast pool first (see wild shape overlay below). When the beast hits 0 HP the form auto-drops and overflow damage continues here.">DRUID HP</div>':'')
        +'<div class="char-hp-big">'
          +'<div class="char-hp-big-num" style="color:'+hpColor+'" title="Click to edit current HP">'
            +'<input class="char-hp-current" type="number" value="'+c.hp+'" data-field="hp" data-idx="'+i+'" title="Current HP">'
            +'<span class="char-hp-big-sep">/</span>'
            +'<input class="char-hp-max" type="number" value="'+c.hpMax+'" data-field="hpMax" data-idx="'+i+'" title="Max HP">'
            +((typeof sktMaxHpLoss === 'function' && sktMaxHpLoss(c))
              ? '<button class="char-hpmax-loss" data-act="hpmax-restore" data-idx="'+i+'" title="'+esc(sktMaxHpTitle(c))+' Click to restore now.">▼'+sktMaxHpLoss(c)+'</button>'
              : '')
          +'</div>'
          +'<div class="char-hp-side">'
            +'<label class="char-hp-temp-row" title="Temporary HP (absorbs damage first)">'
              +'<span>Temp</span>'
              +'<input class="char-hp-temp" type="number" value="'+(c.tempHp||0)+'" data-field="tempHp" data-idx="'+i+'" min="0" aria-label="'+esc(c.name)+' temporary hit points">'
            +'</label>'
          +'</div>'
        +'</div>'
        // Horizontal heal/damage row sits beside/below the HP fields, full
        // width of the card. Bigger tap targets, clearer grouping, and no
        // more 4-tall column that fights with the HP/max/temp inputs above.
        +'<div class="party-hp-dmg" data-idx="'+i+'" title="Type amount, click − to damage (drains temp HP first, applies resist/vuln/immune) or + to heal">'
          +'<button class="party-hp-btn dmg" data-act="hp-damage" data-idx="'+i+'" title="Damage">'+'<span class="hp-dmg-word">Damage</span><span class="hp-dmg-sym">−</span></button>'
          +'<input class="party-hp-amt" type="number" value="'+(this._lastDmgAmount[c.id]||5)+'" min="0" max="999" data-idx="'+i+'" title="Heal / damage amount">'
          +'<button class="party-hp-btn heal" data-act="hp-heal" data-idx="'+i+'" title="Heal (clamped to max)">'+'<span class="hp-dmg-word">Heal</span><span class="hp-dmg-sym">+</span></button>'
          +(()=>{
            // Dropdown panel shows the FULL type name; collapsed chip shows
            // the 2-letter abbreviation. The visible chip text is an overlay
            // <span> sitting on top of a transparent-text <select>.
            const dmgTypes = [
              // "type", not "—": a dash beside − and + read as a third button.
              ['', '— untyped', 'type'],
              ['acid','acid','ac'],['bludgeoning','bludgeoning','bl'],['cold','cold','co'],
              ['fire','fire','fi'],['force','force','fo'],['lightning','lightning','li'],
              ['necrotic','necrotic','ne'],['piercing','piercing','pi'],['poison','poison','po'],
              ['psychic','psychic','ps'],['radiant','radiant','ra'],['slashing','slashing','sl'],
              ['thunder','thunder','th'],
            ];
            const lastType = this._lastDmgType[c.id] || '';
            const lastAbbr = (dmgTypes.find(t => t[0] === lastType) || dmgTypes[0])[2];
            return '<span class="party-hp-type-wrap" title="Damage type — applies this PC\'s resist/vuln/immune (set them in the Stats tab; current: '+(lastType||'untyped')+')">'
              + '<span class="party-hp-type-label">'+lastAbbr+'</span>'
              + '<select class="party-hp-type" data-idx="'+i+'" aria-label="Damage type">'
              + dmgTypes.map(([val,full])=>'<option value="'+val+'"'+(val===lastType?' selected':'')+'>'+full+'</option>').join('')
              + '</select>'
              + '</span>';
          })()
        +'</div>'
        +'<div class="hp-bar-wrap'+(hp.surplus?' hp-surplus':'')+(downed?' downed':'')+'">'
          +'<div class="hp-bar-fill" style="width:'+hpPct+'%;background:'+hpColor+'"></div>'
          +(hp.lostPct ? '<div class="hp-bar-lost" style="width:'+hp.lostPct+'%" title="'+esc(sktMaxHpTitle(c))+'"></div>' : '')
          +(c.tempHp>0 ? '<div class="hp-bar-temp" title="Temp HP: '+c.tempHp+'"></div>' : '')
        +'</div>'
        // Downed banner — shows below the HP bar when at ≤0 HP. Death saves
        // themselves live on the combat slot (combat.js initializes deathSaves
        // on the matching combatant when HP crosses 0 in combat) — we just
        // surface the badge here so the party panel makes the state visible.
        + (downed ? this._downedBadge(c, i) : '')
      +'</div>'
      // Stats: AC, Init, Spd. The AC input has a computed-breakdown tooltip
      // ("10 + 2 DEX + 5 gear = 17") so the DM can see at a glance whether
      // a number looks right. Manual c.acSources entries override the
      // inferred breakdown for DMs who track gear explicitly.
      // …and passive Perception, read-only: a tap lists Investigation and
      // Insight too (D&D Beyond keeps all three in front of the DM).
      +'<div class="char-stats-row'+(pas ? ' four' : '')+'">'
        +'<div class="char-stat"><div class="l">'+ICO('i-shield')+' AC</div>'+(x => x ? '<div class="v" title="'+esc(x.title)+'">'+x.n+'</div>' : '<input type="number" value="'+c.ac+'" data-field="ac" data-idx="'+i+'" title="'+esc(this._acBreakdown(c))+'">')(sktAcNow(c))+'</div>'
        +'<div class="char-stat"><div class="l">'+ICO('i-bolt')+' Init</div><input type="number" value="'+c.init+'" data-field="init" data-idx="'+i+'" aria-label="'+esc(c.name)+' initiative bonus"></div>'
        +(()=>{
          // The speed as it stands — grappled, restrained, exhaustion — the
          // way the sheet and D&D Beyond show it. The card showed the base,
          // so a grappled fighter read 30. The base stays editable here
          // whenever nothing is holding it down.
          const sn = typeof sktSpeedNow === 'function' ? sktSpeedNow(c) : null;
          if (sn && sn.why && sn.ft !== sn.base){
            const tip = sn.why + ': ' + sn.ft + ' ft (' + sn.base + ' ft normally)';
            return '<div class="char-stat spd-now" title="'+esc(tip)+'" aria-label="'+esc(c.name + ' speed — ' + tip)+'"><div class="l">Spd</div><b class="v down">'+sn.ft+'</b></div>';
          }
          return '<div class="char-stat"><div class="l">Spd</div><input type="number" value="'+c.spd+'" data-field="spd" data-idx="'+i+'" aria-label="'+esc(c.name)+' speed"></div>';
        })()
        +(pas ? '<button class="char-stat passive'+(pas.adj > 0 ? ' up' : pas.adj < 0 ? ' down' : '')+'" data-act="passives" data-idx="'+i+'" title="'+esc(pasTip)+'" aria-label="'+esc(c.name + ' — ' + pasTip)+'"><div class="l">'+ICO('i-eye')+' PP</div><b class="v">'+pas.value+'</b></button>' : '')
      +'</div>'
      // Active-form row — class-aware buttons for rage (barbarian) and wild
      // shape (druid). Renders nothing for other classes. When active, the
      // toggle becomes a pill with quick-reference rules and a ✕ to drop.
      + this._formsRow(c, i)
      // Wild Shape beast stats overlay — sits between the forms row and the
      // stats row. Shows beast HP / AC / speed / attacks. Damage from the
      // heal/damage strip routes to beast HP first while this is rendered.
      + this._wildshapeOverlay(c, i)
      // Their creatures (the sheet's Extras), so a griffon isn't forgotten.
      + this._extrasRow(c, i)
      // (Conditions and exhaustion are badges at the top of the card; the ⋯
      // menu puts them on.)
      // Hit dice — only shown when the character has hitDice info from PDF import.
      +this._hitDiceRow(c,i)
      // Resources
      +resHtml
      // Inspiration moved into the status badges row above. To AWARD/grant
      // inspiration (when none is active), use the inspiration buttons in
      // the tab content below — or right-click anywhere on the badge area.
      // For PCs without active inspiration, a small "+ Insp / + Bardic"
      // row sits at the bottom of the card body.
      + (()=>{
          // Only render the "give inspiration" affordance row when neither
          // flavor is active (otherwise the badges above already cover it).
          if (c.inspiration && c.bardicInspiration) return '';
          // Bardic Inspiration is grantable to ANY character (bards can give
          // it out, so any party member can be the recipient). The bardic
          // die-size auto-label still only renders when the recipient is a
          // bard (since the die-size formula keys off bard level), but a
          // non-bard recipient just sees "🎵 Bardic" without the die suffix.
          const bd = this._bardicDie(c);
          const parts = [];
          if (!c.inspiration){
            parts.push(`<button class="insp-give-btn" data-act="insp" data-idx="${i}" title="Grant Heroic Inspiration · right-click for award reasons">${ICO('i-sparkle')} Grant</button>`);
          }
          // Only when some OTHER member of the party is a bard with the pool:
          // a fighter's card offering Bardic Inspiration in a party without a
          // bard was a button that meant nothing.
          const bards = (typeof sktBards === 'function') ? sktBards().filter(b => b.id !== c.id) : [];
          if (!c.bardicInspiration && bards.length){
            const left = bards.reduce((n, b) => n + ((sktBardicPool(b) || {}).current || 0), 0);
            parts.push(`<button class="insp-give-btn bardic" data-act="bardic-give" data-idx="${i}" title="${left ? 'Give Bardic Inspiration from ' + esc(bards.map(b => b.name).join(' or ')) : 'No Bardic Inspiration left'}"${left ? '' : ' disabled'}>${ICO('i-music')} Bardic</button>`);
          }
          return parts.length ? `<div class="insp-give-row">${parts.join('')}</div>` : '';
        })()
      // The card's last roll (from its ⋯ Roll menu). The full sheet — the
      // Sheet button — is the one place for stats, skills, spells, features.
      + this._renderLastRoll(c)
    +'</div>';
  },


  // Features tab — pulls from the loaded 5etools dataset and renders the
  // character's race, class, and subclass features filtered by their level.
  // Falls back to a helpful empty state if c.cls/c.race/c.subclass don't
  // match any loaded entry. Each section is collapsible so a level-15
  // character with 20+ features doesn't dump the whole list at once.
  _tabFeatures(c){
    if (typeof _5eData === 'undefined' || !_5eLoaded){
      return '<div class="sheet-empty">5e data still loading — open this tab again in a moment.</div>';
    }
    const totalLevel = parseInt(c.level || (c.sheet && c.sheet.level) || 0) || 0;
    const clsName = String(c.cls || (c.sheet && c.sheet.class) || '').trim().toLowerCase();
    // Class features are gated by levels in THAT class, not the character
    // level. A Wizard 5 / Fighter 3 is level 8 but has only a 5th-level
    // wizard's features; using the total would invent three she doesn't have.
    // `sheet.classLevels` is only set by a multiclass PDF import, so a
    // single-class character falls straight through to the total.
    const splitLevels = (c.sheet && c.sheet.classLevels) || null;
    const inClass = Array.isArray(splitLevels)
      ? splitLevels.find(p => String(p.cls||'').trim().toLowerCase() === clsName)
      : null;
    const pcLevel = inClass ? inClass.level : totalLevel;
    const subName = String(c.subclass || '').trim().toLowerCase();
    const raceName= String(c.race || '').trim().toLowerCase();

    // Find the matching loaded entries. Classes/subclasses share cat:'class'
    // but disambiguate via _raw — classes have `classFeatures`, subclasses
    // have `subclassFeatures`. We pick the first source-PHB match when
    // multiple exist; the entry's _resolvedFeatures has already been built
    // by data-loader.js.
    const classEntry = clsName
      ? _5eData.find(d => d.cat==='class' && d._raw?.classFeatures && d.name.toLowerCase() === clsName)
      : null;
    // Subclass entries in _5eData carry a displayName like "Battle Master
    // (Fighter)" (so the global search can disambiguate same-named subclasses
    // across classes). For the lookup we want the BARE subclass name — that
    // lives on _raw.name (and _raw.shortName for the short form). We also
    // accept partial matches both directions ("Battle Master" matches
    // "Battlemaster" and vice-versa, after stripping non-alphanumerics) so
    // the DM doesn't have to type the canonical 5etools spelling.
    const normalize = s => String(s||'').toLowerCase().replace(/[^a-z0-9]/g, '');
    const subNameN = normalize(subName);
    const subEntry = (subNameN && clsName)
      ? _5eData.find(d => {
          if (d.cat !== 'class' || !d._raw?.subclassFeatures) return false;
          if (String(d._raw.className||'').toLowerCase() !== clsName) return false;
          const candidates = [d._raw.name, d._raw.shortName, d.name.replace(/\s*\([^)]+\)\s*$/, '')];
          return candidates.some(n => {
            const nN = normalize(n);
            return nN === subNameN || nN.includes(subNameN) || subNameN.includes(nN);
          });
        })
      : null;
    const raceEntry = raceName
      ? _5eData.find(d => d.cat==='race' && d.name.toLowerCase() === raceName)
      : null;

    const flatten = entries => {
      if (!Array.isArray(entries)) return '';
      // Walk 5etools entry array. Handles every common type used in class +
      // subclass features so the rendered text matches what you'd see in
      // the official rulebook (not a stripped-down placeholder).
      const walk = arr => arr.map(e => {
        if (e == null) return '';
        if (typeof e === 'string') return '<p>' + this._renderEntryText(e) + '</p>';
        if (typeof e !== 'object') return '';
        // Bullet list
        if (e.type === 'list' && Array.isArray(e.items)){
          // A named item needs BOTH halves. Testing `it.entries` first threw
          // the name away whenever an item had both, and the name-only branch
          // then looked for `entries` again — so an item carrying its body in
          // `entry` (singular) rendered as a bold heading with nothing under
          // it. Build the label and the body independently.
          return '<ul class="feat-list">' + e.items.map(it => {
            if (typeof it === 'string') return '<li>' + this._renderEntryText(it) + '</li>';
            if (!it || typeof it !== 'object') return '';
            const label = it.name ? '<strong>' + esc(it.name) + '.</strong> ' : '';
            const body  = Array.isArray(it.entries) ? walk(it.entries)
                        : (typeof it.entry === 'string' ? this._renderEntryText(it.entry) : '');
            if (!label && !body) return '';
            return '<li>' + label + body + '</li>';
          }).join('') + '</ul>';
        }
        // Table (Combat Superiority die size, Sneak Attack dice, etc.)
        if (e.type === 'table' && Array.isArray(e.rows)){
          const head = Array.isArray(e.colLabels)
            ? '<thead><tr>'+e.colLabels.map(l => '<th>'+this._renderEntryText(l)+'</th>').join('')+'</tr></thead>'
            : '';
          const body = '<tbody>'+e.rows.map(r => {
            const cells = Array.isArray(r) ? r : (r.row || []);
            return '<tr>'+cells.map(cell => {
              if (typeof cell === 'string') return '<td>'+this._renderEntryText(cell)+'</td>';
              if (cell && typeof cell === 'object'){
                if (cell.type === 'cell' && cell.entry) return '<td>'+walk([cell.entry])+'</td>';
                if (cell.entries) return '<td>'+walk(cell.entries)+'</td>';
                if (cell.roll != null) return '<td>'+esc(String(cell.roll.exact ?? (cell.roll.min+'-'+cell.roll.max)))+'</td>';
              }
              return '<td></td>';
            }).join('')+'</tr>';
          }).join('')+'</tbody>';
          return '<table class="feat-table">'+(e.caption?'<caption>'+esc(e.caption)+'</caption>':'')+head+body+'</table>';
        }
        // Inset / quote — render as block quote
        if (e.type === 'inset' || e.type === 'insetReadaloud' || e.type === 'quote'){
          const body = e.entries ? walk(e.entries) : '';
          const head = e.name ? '<strong>'+esc(e.name)+'.</strong> ' : '';
          return '<blockquote class="feat-quote">'+head+body+'</blockquote>';
        }
        // Spell DC / spell attack auto-text
        if (e.type === 'abilityDc'){
          return '<p><strong>'+esc(e.name||'Spell save DC')+' = 8 + your proficiency bonus + your '+esc(((e.attributes||[]).join('/'))||'spellcasting')+' modifier</strong></p>';
        }
        if (e.type === 'abilityAttackMod'){
          return '<p><strong>'+esc(e.name||'Spell attack bonus')+' = your proficiency bonus + your '+esc(((e.attributes||[]).join('/'))||'spellcasting')+' modifier</strong></p>';
        }
        if (e.type === 'abilityGeneric'){
          return e.text ? '<p>'+this._renderEntryText(e.text)+'</p>' : '';
        }
        // "Options" lists (multiple sub-features the player chooses from —
        // Maneuvers, Eldritch Invocations, Metamagic, etc.) render each as
        // its own named sub-block.
        if (e.type === 'options' && Array.isArray(e.entries)){
          return '<div class="feat-options">'+walk(e.entries)+'</div>';
        }
        // Named feature block — by far the most common: `{name, entries, …}`.
        if (e.name && Array.isArray(e.entries)){
          return '<div class="feat-sub"><strong>'+esc(e.name)+'.</strong> '+walk(e.entries)+'</div>';
        }
        // Anonymous nested entries.
        if (Array.isArray(e.entries)) return walk(e.entries);
        return '';
      }).join('');
      return walk(entries);
    };

    // Names that are pure "choose a subclass" placeholders — the entry text
    // just says "pick a Roguish Archetype" without describing any features.
    // We hide these in the CLASS section because the actual subclass
    // features render in their own section below. Covers 2014 names (per
    // class) AND the 2024 generic "<Class> Subclass" pattern.
    const SUBCLASS_PLACEHOLDER = /^(roguish archetype|martial archetype(?: feature)?|arcane tradition|divine domain|druid circle|sorcerous origin|otherworldly patron|sacred oath|ranger (?:archetype|conclave)|monastic tradition|bard college|primal path|artificer specialist|\w+ subclass|subclass feature)$/i;
    const renderFeatureList = (features, ribbon, opts) => {
      if (!features || !features.length) return '';
      let filtered = features.filter(f => (f.level || 0) <= pcLevel);
      // For the class list, drop subclass-marker placeholders since their
      // text is "choose a subclass" — useless once the subclass section
      // renders the actual features below. Keep them everywhere else.
      if (opts && opts.dropSubclassMarkers){
        filtered = filtered.filter(f => !SUBCLASS_PLACEHOLDER.test(String(f.name||'').trim()));
      }
      if (!filtered.length) return `<div class="sheet-empty">No ${ribbon} features at level ${pcLevel||'?'} yet.</div>`;
      return filtered.map(f =>
        `<details class="feat-block">
          <summary><span class="feat-lvl">L${f.level||'?'}</span> ${esc(f.name)}</summary>
          <div class="feat-body">${flatten(f.entries)}</div>
        </details>`
      ).join('');
    };

    const renderRaceFeatures = (raceObj) => {
      const raw = raceObj && raceObj._raw;
      if (!raw) return '';
      // Race entries can be flat strings + named sub-blocks. We treat each
      // named sub-block as its own collapsible row. Anonymous strings get
      // their own "overview" row at the top.
      const entries = Array.isArray(raw.entries) ? raw.entries : [];
      const named = entries.filter(e => e && typeof e === 'object' && e.name && e.entries);
      const plain = entries.filter(e => !(e && typeof e === 'object' && e.name));
      const out = [];
      if (plain.length){
        out.push(`<details class="feat-block" open>
          <summary><span class="feat-lvl race">RACE</span> Overview</summary>
          <div class="feat-body">${flatten(plain)}</div>
        </details>`);
      }
      named.forEach(e => {
        out.push(`<details class="feat-block">
          <summary><span class="feat-lvl race">RACE</span> ${esc(e.name)}</summary>
          <div class="feat-body">${flatten(e.entries)}</div>
        </details>`);
      });
      return out.join('');
    };

    const sections = [];
    if (raceEntry){
      sections.push(`<div class="sheet-block feat-section">
        <h5>Race: ${esc(raceEntry.name)}${raceEntry._source?` <span class="detail-source-badge">${esc(_formatSource(raceEntry._source))}</span>`:''}</h5>
        ${renderRaceFeatures(raceEntry)}
      </div>`);
    } else if (raceName){
      sections.push(`<div class="sheet-block feat-section"><h5>Race</h5><div class="sheet-empty">No 5etools entry matched "${esc(c.race)}". Check spelling (case-insensitive match on name).</div></div>`);
    }
    if (classEntry){
      sections.push(`<div class="sheet-block feat-section">
        <h5>Class: ${esc(classEntry.name)} <span class="feat-lvl-pill">level ${pcLevel||'?'}</span></h5>
        ${renderFeatureList(classEntry._raw?._resolvedFeatures, 'class', {dropSubclassMarkers:true})}
        ${!subEntry && pcLevel >= 3 ? '<div class="sheet-empty" style="text-align:left;padding:6px 8px">✦ <strong>Subclass features</strong> — set <em>Subclass</em> in Manage Party → ✏ Edit details to see the chosen archetype\'s features.</div>' : ''}
      </div>`);
    } else if (clsName){
      sections.push(`<div class="sheet-block feat-section"><h5>Class</h5><div class="sheet-empty">No 5etools class matched "${esc(c.cls)}". Try "Fighter", "Wizard", etc.</div></div>`);
    }
    if (subEntry){
      sections.push(`<div class="sheet-block feat-section">
        <h5>Subclass: ${esc(subEntry.name)}</h5>
        ${renderFeatureList(subEntry._raw?._resolvedFeatures, 'subclass')}
      </div>`);
    } else if (subName){
      sections.push(`<div class="sheet-block feat-section"><h5>Subclass</h5><div class="sheet-empty">No 5etools subclass matched "${esc(c.subclass)}" for ${esc(c.cls||'class')}.</div></div>`);
    }

    // What this character can actually activate, read off their own imported
    // sheet rather than the rules data. Listed first because it is the
    // shortest answer to "what can they do" — the sections below are the full
    // rules text for every feature the class grants, which is reference.
    // Reference only here; the Turn View and the player's own screen are
    // where these get spent.
    const acts = (typeof sktActivationsOf === 'function') ? sktActivationsOf(c) : [];
    // Rules that are always in effect — advantage on Dexterity saves,
    // Evasion, an immunity — for a character from the builder, which knows
    // which of its features are passive. Shown above the reference text so
    // they are read, not scrolled past.
    const notes = (c.build && c.sheet && Array.isArray(c.sheet.notes)) ? c.sheet.notes : [];
    if (notes.length){
      sections.unshift(`<div class="sheet-block feat-section">
        <h5>Always in effect <span class="feat-lvl-pill">${notes.length}</span></h5>
        ${notes.map(n => `<div class="feat-note">${esc(n)}</div>`).join('')}
      </div>`);
    }
    if (acts.length){
      const pool = n => (Array.isArray(c.resources) ? c.resources : []).find(r => r.name === n);
      // <details>, the same as every other row on this tab. They were flat
      // divs with the description hidden in a title attribute, so clicking
      // one did nothing while the class features right below it opened —
      // and a tooltip is no use at all on a touch screen.
      sections.unshift(`<div class="sheet-block feat-section">
        <h5>Activatable <span class="feat-lvl-pill">${acts.length}</span></h5>
        ${acts.map(a => {
          const p = pool(a.resource || a.name);
          const n = a.amount || 1;
          const unit = p ? (n === 1 ? String(p.name).replace(/s$/, '') : p.name) : '';
          const cost = p ? `${n} ${unit} · ${p.current}/${p.max}` : (a.uses || '');
          const from = (a.feature && a.feature !== a.name) ? a.feature : '';
          return `<details class="feat-block">
            <summary><span class="feat-lvl act">${esc(({ BONUS: 'Bonus', REACT: 'Reaction', ACT: 'Action', MAGIC: 'Magic', SPEC: 'Special', FREE: 'Free', LEG: 'Legendary' })[sktActionShort(a.action)] || String(a.action || '').replace(/^./, c => c.toUpperCase()))}</span> ${esc(a.name)}
              ${cost ? `<span class="feat-cost">${esc(cost)}</span>` : ''}</summary>
            <div class="feat-body">
              ${from ? `<div class="feat-from">from ${esc(from)}</div>` : ''}
              ${a.desc ? `<p>${esc(a.desc)}</p>`
                       : `<p class="sheet-empty" style="text-align:left;padding:0">The sheet doesn't describe this one.</p>`}
            </div>
          </details>`;
        }).join('')}      </div>`);
    }

    if (!sections.length){
      return `<div class="sheet-empty">
        Set <strong>Race</strong>, <strong>Class</strong>, and <strong>Subclass</strong> on this character (Edit details, in the card's ⋯ menu) to see their features here.
      </div>`;
    }
    return sections.join('');
  },

  // Light-weight 5etools entry-string renderer: strips {@tag …} markup down
  // to readable plain text. The full search/popout renderer already handles
  // these at depth — we don't need links here, just clean prose.
  _renderEntryText(s){
    return esc(String(s||'')
      .replace(/\{@(?:dice|damage|hit|d20|chance|recharge|scaledice|scaledamage|h)\s+([^|}]+)(?:\|[^}]*)?\}/gi, '$1')
      .replace(/\{@(?:item|spell|condition|skill|action|sense|ability|race|class|feat|creature|filter|table|book|adventure|background|disease|status|object|vehicle|reward|hazard|deity|deck|card|optfeature|psionic|trap|cult|boon|language|legroup|variantrule|classFeature|subclassFeature|itemMastery|itemProperty)\s+([^|}]+)(?:\|[^}]*)?\}/gi, '$1')
      .replace(/\{@(?:bold|b)\s+([^}]+)\}/gi, '$1')
      .replace(/\{@(?:italic|i)\s+([^}]+)\}/gi, '$1')
      .replace(/\{@note\s+([^}]+)\}/gi, '$1')
      .replace(/\{@\w+\s+([^|}]+)(?:\|[^}]*)?\}/g, '$1'));
  },

  // Resistances / Immunities / Vulnerabilities editor. Three rows of chips,
  // each chip is a damage type, click to cycle through the four states:
  // (none) → resist → immune → vulnerable → (none). Honored by _applyHpDelta
  // when the DM picks a damage type on the heal/damage strip.
  // Stored on c.resistances / c.immunities / c.vulnerabilities as lowercase
  // type strings. Backward-compat: if a PDF later imports these, the lists
  // get unioned (combat tracker style).
  _renderResistances(c){
    const TYPES = SKT_DAMAGE_TYPES;
    const i = state.party.findIndex(p => p.id === c.id);
    const res = new Set((c.resistances    || []).map(x => String(x).toLowerCase()));
    const imm = new Set((c.immunities     || []).map(x => String(x).toLowerCase()));
    const vul = new Set((c.vulnerabilities|| []).map(x => String(x).toLowerCase()));
    // Only render the block if the PC has at least one entry OR the user
    // explicitly toggled it open (cheap: a transient `this._resistancesOpen`
    // map). New PCs see a small "+ Resist/Vuln/Immune" pill that opens it.
    if (!this._resistancesOpen) this._resistancesOpen = {};
    const isOpen = this._resistancesOpen[c.id] === true;
    const hasAny = res.size || imm.size || vul.size;
    if (!hasAny && !isOpen){
      return `<div class="sheet-block sheet-resist-collapsed">
        <button class="btn small" data-act="resist-toggle" data-cid="${esc(c.id)}" title="Edit this character's damage resistances, immunities, and vulnerabilities">+ Resist / Immune / Vuln</button>
      </div>`;
    }
    const chip = (t) => {
      let state, label, cls;
      if (imm.has(t))      { state='immune';     label='IMM'; cls='imm'; }
      else if (res.has(t)) { state='resist';     label='RES'; cls='res'; }
      else if (vul.has(t)) { state='vulnerable'; label='VUL'; cls='vul'; }
      else                 { state='none';       label='—';   cls='none'; }
      const next = state==='none' ? 'resist' : state==='resist' ? 'immune' : state==='immune' ? 'vulnerable' : 'none';
      return `<button class="resist-chip ${cls}" data-act="resist-cycle" data-idx="${i}" data-type="${t}" data-next="${next}" title="${t}: ${state} — click to set ${next}">
        <span class="resist-chip-name">${t}</span>
        <span class="resist-chip-state">${label}</span>
      </button>`;
    };
    return `<div class="sheet-block">
      <h5>Damage Resistances <span class="resist-legend">click to cycle: — → RES → IMM → VUL</span>
        <button class="btn icon-btn" data-act="resist-toggle" data-cid="${esc(c.id)}" title="Hide editor" style="margin-left:auto;padding:1px 6px;font-size:var(--fs-sm)">×</button>
      </h5>
      <div class="resist-grid">${TYPES.map(chip).join('')}</div>
    </div>`;
  },

  // AC breakdown tooltip — best-effort decomposition of c.ac into base 10 +
  // Dex modifier (capped by armor type when we know it) + residual gear.
  // If the DM has populated c.acSources as [{label, value}], we honor that
  // explicitly and show their labelled breakdown instead of inferring.
  // Returns a human-readable string for the input's `title` attribute.
  _acBreakdown(c){
    const ac = c.ac;
    if (ac == null || ac === '') return 'No AC set';
    // Explicit DM-authored breakdown wins.
    if (Array.isArray(c.acSources) && c.acSources.length){
      const sum = c.acSources.reduce((s, x) => s + (parseInt(x.value)||0), 0);
      const parts = c.acSources.map(x => {
        const v = parseInt(x.value)||0;
        return (v >= 0 ? '+' : '') + v + ' ' + (x.label || '');
      });
      const mismatch = sum !== ac ? ` (Σ=${sum}, stored ${ac})` : '';
      return 'AC ' + ac + ': ' + parts.join(', ') + mismatch;
    }
    // Inferred breakdown from Dex.
    const ab = c.abilities || {};
    const dexMod = (typeof ab.dex === 'number') ? Math.floor((ab.dex - 10) / 2) : null;
    if (dexMod == null) return 'AC ' + ac + ' (import a PDF for Dex-based breakdown)';
    const residual = ac - 10 - dexMod;
    // Sign formatting helper. residual can be negative for low-AC PCs (rare).
    const sign = n => (n >= 0 ? '+' : '−') + Math.abs(n);
    let label;
    if (residual === 0)      label = 'Unarmored';
    else if (residual <= 1)  label = 'Mage Armor / Padded';
    else if (residual <= 2)  label = 'Leather + Shield / Studded';
    else if (residual <= 3)  label = 'Studded + Shield / Hide';
    else if (residual <= 4)  label = 'Chain Shirt + Shield / Scale Mail';
    else if (residual <= 5)  label = 'Half Plate + Shield / Chain Mail';
    else if (residual <= 7)  label = 'Plate + Shield / heavy gear';
    else                     label = 'Magical gear';
    return 'AC ' + ac + ': 10 base ' + sign(dexMod) + ' DEX ' + sign(residual) + ' gear (≈ ' + label + ')';
  },

  // Add or remove a condition. Writes to whichever store currently holds it
  // (combat slot if the PC is in combat, else c.conditions on the party
  // member). Adding always writes to the combat slot when one exists so the
  // combat tracker chip stays canonical; otherwise it stores on the party
  // member and gets carried over the next time they join combat.
  // The condition list for a character — checked entries are on them, a
  // click takes one off or puts it on. (Exhaustion has levels: the sheet's
  // stepper and the ⋯ menu's Exhaustion set those.)
  _openCondMenu(i, x, y){
    const c = state.party[i]; if (!c) return;
    const conds = (typeof SEARCH_DATA !== 'undefined') ? SEARCH_DATA.filter(d => d.cat === 'condition' && d.name !== 'Exhaustion') : [];
    if (!conds.length){ showToast('Condition list not loaded yet'); return; }
    const cid = c.id;
    const co = state.combatants.find(x => x.id === c.id);
    const have = new Set([...(c.conditions||[]), ...(co?.conditions||[])]);
    showContextMenu(x, y, conds.map(d => ({ label: d.name, checked: have.has(d.name),
      onClick: () => { const j = state.party.findIndex(p => p.id === cid); if (j >= 0) this._toggleCondition(j, d.name); } })));
  },
  _toggleCondition(i, name){
    const c = state.party[i]; if (!c) return;
    const co = state.combatants.find(x => x.id === c.id);
    // De-duplicated "currently has it" check across both stores.
    const partyHas = Array.isArray(c.conditions) && c.conditions.includes(name);
    const combatHas = co && Array.isArray(co.conditions) && co.conditions.includes(name);
    if (partyHas || combatHas){
      // Remove from both — keeps the two stores from drifting.
      if (partyHas) c.conditions = c.conditions.filter(x => x !== name);
      // (with its timer, and what lasted only while it did: a carrion
      // crawler's Paralyzed stayed when its Poisoned was taken off)
      if (combatHas) Object.assign(co, panelDefs.combat._dropCondWith(co, name));
    } else {
      if (co){
        co.conditions = [...(co.conditions || []), name]; co.condTimers = panelDefs.combat._withoutTimer(co, name);
      } else {
        c.conditions = [...(c.conditions || []), name];
        // "If you are incapacitated or die" — the combat tracker ends it for
        // a creature in the fight (_endConcOnIncap); between fights nothing
        // did, and a stunned or unconscious caster kept Bless going.
        const INC = ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'];
        if (c.concentration && INC.includes(String(name).toLowerCase())){
          const spell = c.concentration; c.concentration = null;
          if (typeof showToast === 'function') showToast(spell + ' ends — ' + c.name + ' is ' + String(name).toLowerCase());
        }
      }
    }
    save(); this._render();
    panelDefs.combat?._render?.();
  },

  // Single place rage is turned on or off. There were two — the pill and the
  // context-menu item — and they had already drifted apart in what they did
  // besides flipping the flag.
  //
  // Entering a rage ends concentration. PHB: "you can't cast spells or
  // concentrate on them while raging", and the rage pill's own tooltip has
  // always said so — it just never happened, so a raging barbarian kept a lit
  // 🌀 chip and the tracker went on prompting for concentration saves on a
  // spell RAW says has already ended. Note this is the OPPOSITE of wild shape,
  // where Sage Advice says concentration survives; the two look similar and
  // are not (see the wild-shape note in AUDIT).
  // Rage lasts 1 minute = 10 rounds. The clock only advances while combat is
  // running, because that is the only place rounds exist — out of combat the
  // rage simply stays up until it's ended by hand, by a rest, or by dropping.
  // See combat._startRound, which ticks it alongside buff durations.
  // 2024's Rage lasts until the end of your next turn and is kept going each
  // turn (an attack, a save forced, or a bonus action), for up to 10 minutes,
  // so its clock is the 10-minute cap: 100 rounds.
  RAGE_ROUNDS: 10,
  RAGE_ROUNDS_2024: 100,

  // Which rules a character plays by: the builder's edition, else what an
  // import recorded, else 2024 — as everywhere else (the sheet, hit dice on
  // a long rest). The table plays the 2024 rules with legacy books allowed.
  _rulesOf(c){ return (c && ((c.build && c.build.edition) || c.rules)) === '2014' ? '2014' : '2024'; },
  // How a pool comes back. The builder writes it on each pool; an imported
  // character's pools have no such field, and so got nothing back on a short
  // rest at all — Rage, Wild Shape, Second Wind, Action Surge, Focus Points.
  // For those, the feature's name and the edition say.
  _RECHARGE_BY_NAME: [
    [/^rage$/i,                                   { '2024': 'short-one', '2014': 'long' }],
    [/^wild shape$/i,                             { '2024': 'short-one', '2014': 'short' }],
    [/^second wind$/i,                            { '2024': 'short-one', '2014': 'short' }],
    [/^channel divinity/i,                        { '2024': 'short-one', '2014': 'short' }],
    [/^action surge$/i,                           'short'],
    [/^(focus|ki)( points)?$/i,                   'short'],
    [/^superiority dice$/i,                       'short'],
    [/^(psychic dice|psionic (energy|power|dice))$/i, { '2024': 'short-one', '2014': 'long' }],
    [/^bardic inspiration$/i,                     (c, self) => self._classLevel(c, 'bard') >= 5 ? 'short' : 'long'],
  ],
  _rechargeOf(c, r){
    if (r.recharge) return r.recharge;
    const hit = this._RECHARGE_BY_NAME.find(([re]) => re.test(String(r.name || '').trim()));
    if (!hit) return /short\s*rest/i.test(r.name || '') ? 'short' : '';
    const v = hit[1];
    return typeof v === 'function' ? v(c, this) : typeof v === 'string' ? v : v[this._rulesOf(c)];
  },
  // A class's own levels (a multiclass druid's Wild Shape goes by druid
  // levels), else the character's level.
  _classLevel(c, key){
    const cl = c && c.sheet && c.sheet.classLevels;
    const hit = Array.isArray(cl) ? cl.find(x => x && x.cls === key) : null;
    return (hit && +hit.level) || parseInt(c && (c.level || (c.sheet && c.sheet.level)) || 1, 10) || 1;
  },
  // Spend one use of a pool the character has, or say there's none left.
  // A character with no such pool (an import, or uses without limit) isn't
  // stopped. Returns false when there was nothing to spend.
  _spendUse(c, name, what){
    const r = (c.resources || []).find(x => x.name === name);
    if (!r) return true;
    if ((+r.current || 0) <= 0){
      const rc = this._rechargeOf(c, r);
      if (typeof showToast === 'function') showToast('No ' + what + ' left — ' + (rc === 'short' || rc === 'short-one' ? 'a short rest brings ' + (rc === 'short-one' ? 'one' : 'them') + ' back' : 'a long rest brings them back'));
      return false;
    }
    r.current = (+r.current || 0) - 1;
    return true;
  },

  // on: entering spends a use of Rage, unless the caller already has (the
  // sheet's Actions spend it themselves): opts.paid.
  _setRage(i, on, opts){
    const c = state.party[i]; if (!c) return;
    if (on && !c.rage && !(opts && opts.paid) && !this._spendUse(c, 'Rage', 'rages')) return;
    const next = {...c, rage: !!on};
    // Elemental Cleaver's infusion is chosen as each rage begins.
    if (on && !c.rage && next.active && next.active['Elemental Cleaver']){ const a = Object.assign({}, next.active); delete a['Elemental Cleaver']; next.active = Object.keys(a).length ? a : null; }
    // Vitality of the Tree (World Tree): entering the rage gives temporary hit
    // points equal to the barbarian level.
    if (on && !c.rage && ((c.sheet || {}).featureList || []).some(f => f && f.name === 'Vitality of the Tree' && !f.info))
      next.tempHp = Math.max(+c.tempHp || 0, this._classLevel(c, 'barbarian') || +c.level || 1);
    next.rageRounds = on ? (this._rulesOf(c) === '2024' ? this.RAGE_ROUNDS_2024 : this.RAGE_ROUNDS) : null;
    let dropped = null;
    if (on && c.concentration){ dropped = c.concentration; next.concentration = null; }
    state.party[i] = next;
    save(); this._render();
    panelDefs.combat?._render?.();
    if (typeof showToast === 'function'){
      showToast(on ? (c.name + ' enters a rage' + (dropped ? ' — ' + dropped + ' ends' : ''))
                   : (c.name + '’s rage ends'));
    }
  },

  // Forms row — toggleable class state for Barbarians (rage) and Druids
  // (wild shape). Renders the right control set based on the character's
  // class string. Empty for other classes so the row adds no chrome unless
  // there's something to show.
  _formsRow(c, i){
    const cls = String(c.cls || c.sheet?.class || '').toLowerCase();
    const isBarb  = /\bbarbarian\b/.test(cls);
    const isDruid = /\bdruid\b/.test(cls);
    const wildshape = c.wildshape || null, poly = wildshape && wildshape.poly;
    if (!isBarb && !isDruid && !poly) return '';
    const raging = !!c.rage;
    const parts = [];
    // Changed by a Polymorph, whatever their class: ✕ ends the spell on them.
    if (poly) parts.push(`<button class="form-pill ws-on" data-act="ws-end" data-idx="${i}" title="Polymorphed into a ${esc(wildshape.name)} by ${esc(poly.byName || '')} — ends with their concentration, or when the form’s hit points are gone. Click to end it.">${ICO('i-paw')} ${esc(wildshape.name)} <span class="form-pill-x">×</span></button>`);
    if (isBarb){
      // Rage damage bonus by level (5e RAW: +2 to lv8, +3 to lv15, +4 at 16+).
      const lvl = this._classLevel(c, 'barbarian');
      const rageDmg = lvl >= 16 ? '+4' : lvl >= 9 ? '+3' : '+2';
      if (raging){
        // Rounds left, when a fight is running to count them. Absent out of
        // combat, where there is no round clock to count against.
        const left = c.rageRounds;
        const leftTxt = left != null ? ` <span class="rage-rounds">${left}</span>` : '';
        const r24 = this._rulesOf(c) === '2024';
        parts.push(`<button class="form-pill rage-on" data-act="rage-off" data-idx="${i}" title="Rage active — Advantage on STR checks/saves · ${rageDmg} damage on STR attacks · Resistance to bludgeoning, piercing, slashing · Can't cast or concentrate${r24 ? ' · Keep it going each turn by attacking, forcing a save or using a bonus action; up to 10 minutes' : ' · Ends early if your turn passes without attacking or taking damage'}${left != null ? ' · ' + left + ' round' + (left===1?'':'s') + ' left' : ''}. Click to end rage.">${ICO('i-burst')} Raging${leftTxt} <span class="form-pill-x">×</span></button>`);
      } else {
        const rr = (c.resources || []).find(x => x.name === 'Rage');
        parts.push(`<button class="form-pill rage-off${rr && (+rr.current || 0) <= 0 ? ' is-spent' : ''}" data-act="rage-on" data-idx="${i}" title="Enter rage${rr ? ' (' + (+rr.current || 0) + ' of ' + rr.max + ' left)' : ''} — Advantage on STR · ${rageDmg} damage · Resist B/P/S · ${this._rulesOf(c) === '2024' ? 'Up to 10 minutes' : 'Lasts 1 minute'}">${ICO('i-burst')} Rage</button>`);
      }
    }
    if (isDruid && !poly){
      if (wildshape){
        parts.push(`<button class="form-pill ws-on" data-act="ws-end" data-idx="${i}" title="Wild Shape active as ${esc(wildshape.name)} — Druid stats hidden, beast HP routes damage first. Click to revert.">${ICO('i-paw')} ${esc(wildshape.name)} <span class="form-pill-x">×</span></button>`);
        parts.push(`<button class="form-pill ws-edit" data-act="ws-edit" data-idx="${i}" title="Edit the beast's HP, AC, speed, attacks">${ICO('i-pencil')}</button>`);
      } else {
        parts.push(`<button class="form-pill ws-off" data-act="ws-start" data-idx="${i}" title="Transform into a beast — opens an editor for the beast's HP, AC, speed, and attacks">${ICO('i-paw')} Wild Shape</button>`);
      }
    }
    return `<div class="char-forms-row">${parts.join('')}</div>`;
  },

  // Wild Shape stats overlay — visible only when c.wildshape is set. Shows
  // the beast's HP bar + AC + Speed + attacks. The card's editable druid
  // HP/AC stay rendered above (in the normal HP block & stats row); damage
  // from the heal/damage strip routes through _applyHpDelta which checks
  // c.wildshape and decrements beast HP first.
  _wildshapeOverlay(c, i){
    const ws = c.wildshape;
    if (!ws || !ws.name) return '';
    const max = ws.hpMax || ws.hp || 1, tempModel = !!ws.tempModel;
    const pct = Math.max(0, Math.min(100, Math.round((ws.hp / max) * 100)));
    const color = pct > 50 ? 'var(--success)' : pct > 25 ? 'var(--warning)' : 'var(--danger)';
    // Hydrate display-only fields from _5eData on demand. The snapshot only
    // stores name/slug/hp/ac/resist/etc. — keeps every save() tiny. If the
    // dataset isn't loaded yet (rare; race on a fresh refresh), we render
    // just the HP/AC/damage-mods which the snapshot does carry.
    const beastEntry = (typeof _5eData !== 'undefined' && _5eLoaded && ws.slug)
      ? _5eData.find(d => d.cat === 'monster' && d._slug === ws.slug)
      : null;
    const raw = beastEntry?._raw || null;
    const mod = v => v == null ? '' : ' (' + (((v-10)>>1) >= 0 ? '+' : '') + ((v-10)>>1) + ')';
    const ab = raw
      ? [
          raw.strength!=null    ? `STR ${raw.strength}${mod(raw.strength)}`         : '',
          raw.dexterity!=null   ? `DEX ${raw.dexterity}${mod(raw.dexterity)}`       : '',
          raw.constitution!=null? `CON ${raw.constitution}${mod(raw.constitution)}` : '',
        ].filter(Boolean).join(' · ')
      : '';
    const speed = raw
      ? (typeof raw.speed === 'string' ? raw.speed : (raw.speed?.walk ? String(raw.speed.walk).replace(/\s*ft\.?\s*$/i, '') + ' ft' : ''))
      : '';
    // raw.senses is an OBJECT like {darkvision:'60 ft.', passive_perception:13}
    // — flatten it to a readable string. Falls back to a plain string when
    // data shape varies. Passive perception goes last as "PP 13".
    const senses = (() => {
      const s = raw?.senses;
      if (!s) return '';
      if (typeof s === 'string') return s;
      if (typeof s !== 'object') return String(s);
      const parts = [];
      Object.entries(s).forEach(([k, v]) => {
        if (k === 'passive_perception' || k === 'passive') return; // last
        const label = k.replace(/_/g,' ');
        parts.push(label + (v ? ' ' + v : ''));
      });
      const pp = s.passive_perception ?? s.passive;
      if (pp != null) parts.push('passive Perception ' + pp);
      return parts.join(', ');
    })();
    const fmtAction = a => {
      // sktPlainEntries first: this is a one-line plain-text summary, so the
      // parser's inline markers have to become ordinary punctuation here.
      const desc = sktPlainEntries(a.desc).replace(/\s+/g, ' ').trim();
      return a.name + (desc ? ': ' + (desc.length > 220 ? desc.slice(0, 217) + '…' : desc) : '');
    };
    const actions = raw ? (raw.actions || []).map(fmtAction).join('\n') : '';
    const traits  = raw ? (raw.special_abilities || []).map(fmtAction).join('\n') : '';
    const dmgMods = [];
    if (ws.immunities?.length)      dmgMods.push(`IMM: ${ws.immunities.join(', ')}`);
    if (ws.resistances?.length)     dmgMods.push(`RES: ${ws.resistances.join(', ')}`);
    if (ws.vulnerabilities?.length) dmgMods.push(`VUL: ${ws.vulnerabilities.join(', ')}`);
    return `<div class="char-wildshape">
      <div class="ws-head">
        <span class="ws-icon">${ICO('i-paw')}</span>
        <span class="ws-name">${esc(ws.name)}${ws.cr!=null?` <span class="ws-cr">CR ${esc(String(ws.cr))}</span>`:''}</span>
        <span class="ws-stats">
          ${tempModel ? `<span title="2024 ${sktFormWord(ws)}: you keep your own hit points, with the temporary ones it gave you on top (shown with your HP above)">♥ your own HP + temp</span>` : `<span title="Beast HP — damage from the strip drains here first">♥ ${ws.hp}/${ws.hpMax||ws.hp}</span>`}
          ${ws.ac!=null ? `<span title="Beast AC">⛨ ${ws.ac}</span>` : ''}
          ${speed ? `<span title="Beast speed">⇒ ${esc(speed)}</span>` : ''}
        </span>
      </div>
      ${tempModel ? '' : `<div class="ws-bar"><div class="ws-bar-fill" style="width:${pct}%;background:${color}"></div></div>`}
      ${ab ? `<div class="ws-abilities">${esc(ab)}</div>` : ''}
      ${senses ? `<div class="ws-senses">${esc(senses)}</div>` : ''}
      ${dmgMods.length ? `<div class="ws-mods">${esc(dmgMods.join(' · '))}</div>` : ''}
      ${traits ? `<details class="ws-section"><summary>Traits</summary><pre class="ws-block">${esc(traits)}</pre></details>` : ''}
      ${actions ? `<details class="ws-section" open><summary>Actions</summary><pre class="ws-block">${esc(actions)}</pre></details>` : ''}
    </div>`;
  },

  // Wild-Shape beast picker. Pulls beasts from the loaded 5etools dataset
  // and hydrates the wildshape snapshot from the chosen beast's stat block.
  //
  // Druid level gates the eligible CR (5e RAW): lv1 → CR 1/4 (no climb/swim
  // restrictions removed at lv4), lv4 → CR 1/2, lv8 → CR 1. We show every
  // beast regardless and add a chip badge for "above your CR" — Circle of
  // the Moon and homebrew vary, so the DM gets the final call.
  _editWildShape(i, onPick){
    const c = state.party[i]; if (!c) return;
    if (typeof _5eData === 'undefined' || !_5eLoaded){
      showToast('5e bestiary still loading — try again in a moment');
      return;
    }
    // Beasts only. Filter on the parsed creature type — _raw.type can be
    // a string or {type, tags}; the stored type field in the catalog is the
    // human-readable type that data-loader.js builds. We match case-insensitively.
    // Also honor the global hidden-books/adventures filter via the
    // 'wildshape' consumer key (toggle in Books / Adventures panels).
    const isHidden = (src) => (typeof window.SKT_IS_SOURCE_HIDDEN === 'function')
      && window.SKT_IS_SOURCE_HIDDEN('wildshape', src);
    const all = _5eData
      .filter(d => d.cat === 'monster' && /beast/i.test(d._raw?.type || ''))
      .filter(d => !isHidden(d._source))
      .sort((a,b) => {
        // Sort by CR first, then name. Low-CR beasts (the ones druids
        // actually shape into) bubble to the top.
        // _raw.challenge_rating is a STRING built by _parseCR (e.g. "1/4",
        // "1", "5", "None"). parseFloat("1/4") = 1, parseFloat("None") = NaN
        // — handle fractions and unknowns explicitly so the sort is right.
        const toN = s => {
          const v = String(s ?? '').trim();
          if (!v || v === 'None' || v === '—') return 999;
          if (v.includes('/')){ const [p,q] = v.split('/').map(parseFloat); return q ? p/q : 999; }
          const n = parseFloat(v);
          return Number.isFinite(n) ? n : 999;
        };
        const ca = toN(a._raw?.challenge_rating);
        const cb = toN(b._raw?.challenge_rating);
        if (ca !== cb) return ca - cb;
        return a.name.localeCompare(b.name);
      });
    if (!all.length){ showToast('No beasts in the loaded data'); return; }

    const druidLvl = this._classLevel(c, 'druid');
    const crCap = this._wildShapeCrCap(c, druidLvl);
    const ed = this._rulesOf(c);
    // Each new form costs a use; with none left, say so instead of opening.
    const wsr = (c.resources || []).find(x => x.name === 'Wild Shape');
    if (wsr && (+wsr.current || 0) <= 0){
      showToast('No Wild Shape uses left — ' + (this._rechargeOf(c, wsr) === 'short-one' ? 'a short rest brings one back' : 'a short rest brings them back'));
      return;
    }
    // Movement a form may not have yet: 2014, no flying or swimming before
    // 4th level and no flying before 8th; 2024, no flying before 8th.
    const noFly = druidLvl < 8, noSwim = ed === '2014' && druidLvl < 4;
    const moves = raw => { const s = raw.speed; const t = typeof s === 'string' ? s : JSON.stringify(s || {}); return { fly: /fly/i.test(t), swim: /swim/i.test(t) }; };

    // 2024: a druid knows only so many forms (4 at druid level 2, 6 at 4, 8
    // at 8) and swaps one after each long rest. Starred (★) in the list and
    // first in it; a form picked while there's room is learned. Over the
    // count it's still allowed — a warning, like the CR cap's.
    const kCap = this._wsKnownCap(c, druidLvl);
    const known = () => (state.party[i] && state.party[i].wsForms) || [];
    const isKnown = d => known().some(k => k && k.name === d.name && (!k.source || !d._source || k.source === d._source));
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const renderList = (q) => {
      const qn = (q || '').toLowerCase().trim();
      const list = backdrop.querySelector('#ws-pick-list');
      // Search matches name OR source (code AND friendly name) so the DM
      // can filter by book — type "MM", "Monster Manual", "Volo", etc.
      let pool = qn
        ? all.filter(d => {
            if (d.name.toLowerCase().includes(qn)) return true;
            const src = (d._source || '').toLowerCase();
            if (src.includes(qn)) return true;
            const srcLabel = (typeof _formatSource === 'function' ? _formatSource(d._source||'') : '').toLowerCase();
            if (srcLabel.includes(qn)) return true;
            return false;
          })
        : all;
      if (kCap){
        const k = pool.filter(isKnown); pool = k.concat(pool.filter(d => !isKnown(d)));
        const n = backdrop.querySelector('#ws-known-n'); if (n) n.textContent = known().length + ' of ' + kCap;
      }
      list.innerHTML = pool.slice(0, 240).map(d => {
        const raw = d._raw || {};
        // raw.challenge_rating is a string from _parseCR ("1/4", "1", "None")
        const crStr = String(raw.challenge_rating ?? '').trim() || '?';
        const crNum = /^\d+(\.\d+)?$/.test(crStr)
          ? parseFloat(crStr)
          : /^1\/(\d+)$/.test(crStr)
            ? 1 / parseInt(crStr.split('/')[1])
            : NaN;
        const overCap = Number.isFinite(crNum) && crNum > crCap;
        const mv = moves(raw), badMove = (noFly && mv.fly) ? 'a flying speed (not before 8th level)' : (noSwim && mv.swim) ? 'a swimming speed (not before 4th level)' : '';
        const hp = raw.hit_points || raw.hp || '?';
        const ac = (Array.isArray(raw.armor_class) ? raw.armor_class[0]?.value : raw.armor_class) || raw.ac || '?';
        // Source badge — uses _formatSource so book codes like "MM" / "XMM"
        // / "VGM" render as their friendly names. Falls back to the raw
        // code when the formatter doesn't know it.
        const src = d._source || '';
        const srcLabel = (src && typeof _formatSource === 'function')
          ? _formatSource(src) : src;
        return `<div class="bestiary-pick-row" data-slug="${esc(d._slug)}">
          <div class="bestiary-pick-left">
            ${kCap ? `<button class="ws-know${isKnown(d) ? ' on' : ''}" data-ws-know="${esc(d._slug)}" aria-pressed="${isKnown(d)}" title="${isKnown(d) ? 'One of your known forms — tap to forget it' : 'Learn this form'}">${isKnown(d) ? '★' : '☆'}</button>` : ''}
            <span class="bestiary-pick-name">${esc(d.name)}</span>
            ${src ? `<span class="detail-source-badge" title="From ${esc(srcLabel)}">${esc(srcLabel)}</span>` : ''}
            ${overCap?'<span class="ws-cr-warn" title="Above your druid-level CR cap (vanilla 5e) — Circle of the Moon may override">⚠</span>':''}
            ${!overCap && badMove ? `<span class="ws-cr-warn" title="This beast has ${badMove}">⚠</span>` : ''}
          </div>
          <span class="bestiary-pick-meta">CR ${esc(crStr)} · HP ${esc(String(hp))} · AC ${esc(String(ac))}</span>
        </div>`;
      }).join('') || '<div style="padding:14px;text-align:center;color:var(--text-muted);font-size:var(--fs-md)">No beasts match.</div>';
    };
    const cur = c.wildshape || {};
    backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:540px;max-width:92vw">
      <h3>🐺 Wild Shape — ${esc(c.name)}</h3>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">
        <span style="font-size:var(--fs-sm);color:var(--text-muted)">Druid lv ${druidLvl} · CR cap ≤ ${crCap}${noFly ? ' · no flying' + (noSwim ? ' or swimming' : '') : ''}${kCap ? ' · known forms <b id="ws-known-n"></b>' : ''}${wsr ? ' · ' + (+wsr.current || 0) + ' of ' + wsr.max + ' uses left' : ''}</span>
        <span style="flex:1"></span>
        ${cur.name ? `<button class="btn small" id="ws-revert" title="Drop the current form">↩ Revert (${esc(cur.name)})</button>` : ''}
      </div>
      <input type="search" id="ws-pick-search" placeholder="Search beasts by name or source (Wolf · Volo · MM …)" autocomplete="off"
        style="width:100%;background:var(--panel-2);border:1px solid var(--border);color:var(--text);padding:8px 10px;border-radius:5px;font-size:var(--fs-md);margin-bottom:10px">
      <div id="ws-pick-list" style="max-height:380px;overflow-y:auto;border:1px solid var(--border);border-radius:5px;background:var(--panel-2)"></div>
      <div class="modal-actions"><button class="btn" id="ws-pick-close">Close</button></div>
    </div>`;
    document.body.appendChild(backdrop);
    renderList('');
    const close = () => backdrop.remove();
    backdrop.querySelector('#ws-pick-search').addEventListener('input', e => renderList(e.target.value));
    backdrop.querySelector('#ws-pick-close').addEventListener('click', close);
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    backdrop.querySelector('#ws-revert')?.addEventListener('click', () => {
      close();
      this._endWildShape(i);
    });
    backdrop.querySelector('#ws-pick-list').addEventListener('click', e => {
      const kb = e.target.closest('[data-ws-know]');
      if (kb){
        const d = all.find(x => x._slug === kb.dataset.wsKnow); if (!d) return;
        if (isKnown(d)) this._wsForget(i, d);
        else if (known().length >= kCap){ showToast(c.name + ' knows ' + kCap + ' forms already — forget one first (one swap after each long rest)'); return; }
        else this._wsLearn(i, d);
        renderList(backdrop.querySelector('#ws-pick-search').value);
        return;
      }
      const row = e.target.closest('.bestiary-pick-row'); if (!row) return;
      const d = all.find(x => x._slug === row.dataset.slug); if (!d) return;
      if (kCap && !isKnown(d)){
        if (known().length < kCap){ this._wsLearn(i, d); showToast(d.name + ' is now one of ' + c.name + '’s known forms (' + known().length + ' of ' + kCap + ')'); }
        else showToast('The ' + d.name + ' isn’t one of ' + c.name + '’s ' + kCap + ' known forms — after a long rest, swap one (★ in the list)');
      }
      this._applyWildShape(i, d);
      close();
      if (typeof onPick === 'function') onPick(d);
    });
    setTimeout(() => backdrop.querySelector('#ws-pick-search').focus(), 30);
  },

  // Snapshot a 5etools beast entry into c.wildshape. Pulls HP / AC / speed /
  // actions / traits / saves / damage modifiers verbatim from the parsed
  // _raw block. Druid concentration drops on initial transform (5e RAW).
  // Pull individual damage types out of a monster's resist/immune/vuln list.
  //
  // The converted data does NOT give one type per entry. A single element is
  // often a comma-joined run — "bludgeoning, piercing, slashing" — and may
  // carry a qualifier, "…from nonmagical attacks". The old mapping lowercased
  // each element whole, so the stored list held one long string and
  // _applyHpDelta's exact-match test could never match "slashing" against it.
  // Every wild-shaped beast's resistances were therefore stored and then
  // silently ignored: an Earth Elemental took full damage from the very types
  // it resists.
  //
  // Qualifiers are dropped, so "…from nonmagical attacks" resists magical ones
  // too. That is over-generous, but it is the smaller error — until now the
  // resistance simply never applied, and the damage toast names the reason so
  // the DM can override.
  _DMG_TYPES: ['acid','bludgeoning','cold','fire','force','lightning','necrotic',
               'piercing','poison','psychic','radiant','slashing','thunder'],
  _damageTypesFrom(arr){
    const out = new Set();
    (Array.isArray(arr) ? arr : []).forEach(x => {
      const s = String(typeof x === 'string' ? x : (x && x.name) || '').toLowerCase();
      this._DMG_TYPES.forEach(t => { if (s.includes(t)) out.add(t); });
    });
    return [...out];
  },

  // The highest CR a druid can shape into: 1/4 from 2nd level, 1/2 from 4th,
  // 1 from 8th; a Circle of the Moon druid a third of their level (at least 1).
  // 2024's Known Forms (the Druid table): 4 at druid level 2, 6 at 4, 8 at
  // 8. 2014 has no such count: 0, no limit.
  _wsKnownCap(c, lvl){
    if (this._rulesOf(c) !== '2024') return 0;
    return lvl >= 8 ? 8 : lvl >= 4 ? 6 : lvl >= 2 ? 4 : 0;
  },
  _wsLearn(i, d){
    const p = state.party[i]; if (!p) return;
    p.wsForms = (p.wsForms || []).concat([{ name: d.name, source: d._source || '' }]); save();
  },
  _wsForget(i, d){
    const p = state.party[i]; if (!p) return;
    p.wsForms = (p.wsForms || []).filter(k => !(k && k.name === d.name && (!k.source || !d._source || k.source === d._source))); save();
  },
  _wildShapeCrCap(c, lvl){
    const moon = /moon/i.test(String(c.subclass || (c.build && c.build.subclass) || ''));
    if (moon) return (c.rules || (c.build && c.build.edition)) === '2014' && lvl < 6 ? 1 : Math.max(1, Math.floor(lvl / 3));
    return lvl >= 8 ? 1 : lvl >= 4 ? 0.5 : 0.25;
  },

  // A new form spends a use of Wild Shape (opts.paid: the caller already did).
  //
  // 2014: you take the beast's hit points; damage comes off them first and
  // what's left over carries to you when the form drops (_applyHpDelta).
  // 2024: you keep your own hit points and gain temporary ones equal to your
  // druid level, three times that for a Circle of the Moon druid, who also
  // has AC 13 + Wisdom modifier if that's higher than the beast's.
  _applyWildShape(i, beast, opts){
    const c = state.party[i]; if (!c || !beast) return;
    if (!(opts && opts.paid) && !this._spendUse(c, 'Wild Shape', 'Wild Shape uses')) return;
    const raw = beast._raw || {};
    let ac = (Array.isArray(raw.armor_class) ? raw.armor_class[0]?.value : raw.armor_class) || 10;
    let hp = parseInt(raw.hit_points || raw.hp || 1) || 1;
    const r24 = this._rulesOf(c) === '2024';
    const moon = /moon/i.test(String(c.subclass || (c.build && c.build.subclass) || ''));
    let temp = 0;
    if (r24){
      temp = this._classLevel(c, 'druid') * (moon ? 3 : 1);
      if (moon){ const wis = Math.floor(((+(c.abilities && c.abilities.wis) || 10) - 10) / 2); ac = Math.max(ac, 13 + wis); }
      hp = 0;
    }
    // Tiny snapshot — only the fields the damage handler needs at click
    // time. Display data (actions, traits, ability scores, senses, AC desc,
    // speed) is fetched fresh from _5eData at render time using the slug.
    // Keeps every `save()` (and Firebase push) under a few hundred bytes
    // even when the form is a complex beast.
    const ws = {
      name: beast.name,
      slug: beast._slug,
      source: beast._source,
      hp, hpMax: hp,
      ac,
      resistances:    this._damageTypesFrom(raw.damage_resistances),
      immunities:     this._damageTypesFrom(raw.damage_immunities),
      vulnerabilities:this._damageTypesFrom(raw.damage_vulnerabilities),
      cr: raw.challenge_rating ?? null,
    };
    if (r24) ws.tempModel = true;
    state.party[i] = {...c, wildshape: ws};
    // Temporary hit points don't stack: keep whichever is more.
    if (temp > (c.tempHp || 0)) state.party[i].tempHp = temp;
    // Concentration SURVIVES wild shape. This used to clear it, citing RAW;
    // the Sage Advice Compendium says the opposite — a druid can keep
    // concentrating on a spell while transformed, because Wild Shape forbids
    // *casting* and maintaining a spell already in flight isn't casting.
    save();
    this._render();
    // Combat tracker mirrors rage/wildshape chips from partyMatch — nudge it
    // to re-render now so the chip appears instantly instead of waiting for
    // the next unrelated render. Same for _endWildShape and rage toggles.
    panelDefs.combat?._render?.();
    showToast(c.name + ' transforms into ' + ws.name + (temp ? ' — ' + temp + ' temporary hit points' : ''));
  },

  // Drop wild shape — revert to druid form. Carry any HP overflow if the
  // beast was at 0 (rare on a manual ✕ click but handled cleanly).
  _endWildShape(i){
    const c = state.party[i]; if (!c || !c.wildshape) return;
    if (c.wildshape.poly && panelDefs.combat){
      const by = c.wildshape.poly.by, w = state.party.find(p => p.id === by) || state.combatants.find(x => x.id === by);
      panelDefs.combat._polyOff(c.id);
      if (w && w.concentration === 'Polymorph' && !state.party.some(p => p.wildshape && p.wildshape.poly && p.wildshape.poly.by === by) && !state.combatants.some(x => x.poly && x.poly.by === by)) w.concentration = null;
    } else state.party[i] = {...c, wildshape: null};
    save();
    this._render();
    panelDefs.combat?._render?.();
    showToast(c.name + ' reverts to their normal form');
  },

  // Class → accent color. Drives the left-edge stripe on each party card so
  // a glance across the panel identifies the party comp by color. Lowercase
  // match on the c.cls string (multiclass "Fighter/Wizard" uses the first
  // class). Default falls back to the workspace accent color.
  _classColor(c){
    const COLORS = {
      barbarian:'#c25450', bard:'#c08fde', cleric:'#e8c75f', druid:'#6b9e6b',
      fighter:'#a0a0a8', monk:'#c9a050', paladin:'#d4d4dc', ranger:'#6b8f6b',
      rogue:'#6a6a72', sorcerer:'#e892a0', warlock:'#8a4fa0', wizard:'#5e8fc8',
      artificer:'#c47a52', blood_hunter:'#7c1f1f',
    };
    const cls = String(c.cls || c.sheet?.class || '').toLowerCase();
    for (const k of Object.keys(COLORS)){
      if (cls.includes(k.replace('_',' '))) return COLORS[k];
    }
    return 'var(--accent)';
  },

  // Header status badges. Renders only ACTIVE states (concentration spell,
  // rage, wild shape, heroic/bardic inspiration). Empty → returns ''. Each
  // badge is clickable to manage that state. Lives right under the name so
  // the eye catches it before falling to HP.
  _statusBadges(c, i, extra){
    const badges = [];
    // Enough experience for the next level.
    if (c.build && c.build.advancement === 'xp' && (c.level || 1) < 20 && (+c.xp || 0) >= sktXpFor((c.level || 1) + 1) && typeof openCharBuilder === 'function'){
      badges.push(`<span class="status-badge levelup" data-act="xp-levelup" data-idx="${i}" title="${esc(String(c.xp))} XP — click to level up">${ICO('i-up')} Level up</span>`);
    }
    if (c.concentration){
      badges.push(`<span class="status-badge conc" data-act="conc-drop" data-idx="${i}" title="Concentrating on ${esc(c.concentration)} — click to drop">${ICO('i-conc')} ${esc(c.concentration)}</span>`);
    }
    // Rage and Wild Shape have their own pills in the forms row, which only
    // compact view hides: a full card showed each twice.
    const compact = !!(state.settings && state.settings.partyCompact);
    if (c.rage && compact){
      badges.push(`<span class="status-badge rage" data-act="rage-off" data-idx="${i}" title="Raging — adv on STR · resist B/P/S${c.rageRounds != null ? ' · ' + c.rageRounds + ' round' + (c.rageRounds===1?'':'s') + ' left' : ''} · click to end">${ICO('i-burst')} Rage${c.rageRounds != null ? ' ' + c.rageRounds : ''}</span>`);
    }
    if (c.wildshape && c.wildshape.name && compact){
      badges.push(`<span class="status-badge wildshape" data-act="ws-end" data-idx="${i}" title="Wild Shape as ${esc(c.wildshape.name)} — click to revert">${ICO('i-paw')} ${esc(c.wildshape.name)}</span>`);
    }
    if (c.inspiration){
      badges.push(`<span class="status-badge insp" data-act="insp" data-idx="${i}" title="Heroic Inspiration — click to spend">${ICO('i-sparkle')} Inspiration</span>`);
    }
    if (c.bardicInspiration){
      // The die is the BARD's, carried on the grant; the recipient's own
      // class has nothing to do with it.
      const bd = typeof c.bardicInspiration === 'string' ? c.bardicInspiration : this._bardicDie(c);
      badges.push(`<span class="status-badge bardic" data-act="bardic-insp" data-idx="${i}" title="Bardic Inspiration${bd?' '+bd:''}${c.bardicFrom ? ' from ' + esc(c.bardicFrom) : ''} — click when it is used">${ICO('i-music')} Bardic${bd?' '+bd:''}</span>`);
    }
    // Conditions — the fight's copy while the character is in one, the party
    // record's otherwise — and the exhaustion level. The card showed neither,
    // so a glance at the party didn't say who was poisoned, prone or tired.
    // A click takes a condition off, as on the Combat Tracker's card.
    {
      const co = (state.combatants || []).find(x => x && x.id === c.id);
      const seen = new Set();
      [...((co && co.conditions) || []), ...(c.conditions || [])].forEach(n => {
        if (!n || seen.has(n) || n === 'Exhaustion') return; seen.add(n);
        badges.push(`<span class="status-badge cond" data-act="cond-remove" data-idx="${i}" data-cond="${esc(n)}" title="${esc(n)} — click to remove">${esc(n)}</span>`);
      });
      const exh = Math.max(0, Math.min(6, +c.exhaustion || 0));
      if (exh) badges.push(`<span class="status-badge exh" title="Exhaustion level ${exh} — change it on the sheet or with Exhaustion in the ⋯ menu">Exhaustion ${exh}</span>`);
      sktScoreLosses(c).forEach(x => badges.push(`<span class="status-badge cond" data-act="score-restore" data-idx="${i}" data-ab="${x.ab}" title="${esc(x.text)} until a short or long rest — click to restore it now">${esc(x.text)}</span>`));
    }
    return `<div class="char-status-badges${badges.length || extra ? '' : ' empty'}">${badges.join('')}${extra || ''}</div>`;
  },

  // Bardic Inspiration die-size ladder (5e RAW): d6 at lv1, d8 at lv5, d10
  // at lv10, d12 at lv15. Returns the die string when this character is a
  // bard (multiclass detection is "class string contains 'bard'") or null
  // when the auto-display doesn't apply. The DM can still toggle Bardic
  // Inspiration regardless; the die-size label is just a reminder.
  _bardicDie(c){
    const sheet = c.sheet || {};
    const cls = (c.cls || sheet.class || '').toLowerCase();
    if (!/\bbard\b/.test(cls)) return null;
    const lvl = parseInt(c.level || sheet.level || 0, 10);
    if (!lvl) return null;
    if (lvl >= 15) return 'd12';
    if (lvl >= 10) return 'd10';
    if (lvl >= 5)  return 'd8';
    return 'd6';
  },

  // Roll a d20 with an integer modifier. opts.mode: 'normal'|'adv'|'dis'.
  // Returns the result object the Stats tab renders in its "Last roll"
  // strip. Uses the global d20() helper from utils.js. Crit/fumble are
  // detected on the natural d20 (not the modified total).
  _rollD20(mod, opts){
    const mode = (opts && opts.mode) || 'normal';
    if (mode === 'adv' || mode === 'dis'){
      const a = d20(), b = d20();
      const used = (mode === 'adv') ? Math.max(a, b) : Math.min(a, b);
      return {
        natural: used,
        rolls: [a, b],
        kept: (mode === 'adv') ? (a >= b ? 0 : 1) : (a <= b ? 0 : 1),
        mod: mod || 0,
        total: used + (mod || 0),
        crit: used === 20,
        fumble: used === 1,
        mode,
        label: opts?.label || '',
      };
    }
    const n = d20();
    return {
      natural: n,
      rolls: [n],
      kept: 0,
      mod: mod || 0,
      total: n + (mod || 0),
      crit: n === 20,
      fumble: n === 1,
      mode: 'normal',
      label: opts?.label || '',
    };
  },


  // Tiny dice-expression evaluator. Accepts things like:
  //   "2d6+3", "1d8 +5", "1d10+3 piercing", "2d6+1d4+3 fire", "1d8"
  // Returns { total, breakdown, type } where breakdown is the human-readable
  // string with individual rolls. On crit, each NdN term doubles (the rule is
  // "double the dice", so 2d6+3 becomes 4d6+3, not 2d6+3 doubled). Unparsed
  // input degrades gracefully — returns the raw string in breakdown.
  _rollDamageExpr(expr, crit){
    let raw = String(expr || '').trim();
    if (!raw) return null;
    // Versatile weapons are written "1d8/1d10" on a character sheet, meaning
    // one-handed OR two-handed — not both. The tokenizer treated the slash as
    // noise and rolled every die it found, so a longsword swung for 1d8+1d10
    // and quietly hit about 60% too hard. Keep the first alternative, which is
    // the one-handed value and the conventional default.
    //
    // Collapse only the DICE PAIR, not the whole string: splitting on the
    // slash threw away anything after it, so "1d8/1d10 +3" lost its +3 and
    // rolled a bare d8.
    raw = raw.replace(/(\d+d\d+)\s*\/\s*\d+d\d+/g, '$1').trim();
    // Split off the trailing "type" word(s) so "2d6+3 slashing" pulls out
    // "slashing" cleanly. Everything not part of the math goes to type.
    const typeMatch = raw.match(/\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder|healing)\b/i);
    const dmgType = typeMatch ? typeMatch[1].toLowerCase() : '';
    const expression = raw.replace(/\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder|healing)\b/ig, '').trim();
    // Tokenize: NdN, signed integers, plus/minus separators. Anything weird
    // → fall through to "couldn't parse" branch.
    const terms = [];
    const re = /([+-]?\s*\d+d\d+|[+-]?\s*\d+)/g;
    let m;
    while ((m = re.exec(expression)) !== null){
      terms.push(m[0].replace(/\s+/g, ''));
    }
    if (!terms.length) return { total: 0, breakdown: raw, type: dmgType };
    let total = 0;
    const parts = [];
    for (const t of terms){
      const sign = t.startsWith('-') ? -1 : 1;
      const body = t.replace(/^[+-]/, '');
      const dm = body.match(/^(\d+)d(\d+)$/);
      if (dm){
        let n = parseInt(dm[1], 10);
        const sides = parseInt(dm[2], 10);
        if (crit) n *= 2;             // crit doubles the dice
        const rolls = [];
        for (let i = 0; i < n; i++){
          rolls.push(sktD(sides));
        }
        const sub = rolls.reduce((a,b)=>a+b, 0) * sign;
        total += sub;
        parts.push((sign < 0 ? '−' : '') + n + 'd' + sides + ' [' + rolls.join(',') + ']');
      } else {
        const k = parseInt(body, 10) * sign;
        if (Number.isFinite(k)){
          total += k;
          parts.push((k >= 0 ? '+' : '−') + Math.abs(k));
        }
      }
    }
    return { total, breakdown: parts.join(' '), type: dmgType, crit: !!crit };
  },

  // Apply +/- HP to party member `i`, draining tempHp first on damage. When
  // dmgType is supplied AND the PC has matching entries in c.immunities /
  // c.resistances / c.vulnerabilities (DM-managed arrays of lowercase type
  // strings), the damage is nulled / halved / doubled before any temp-HP
  // math. Mirrors to combat tracker via syncPartyToCombat so an in-combat PC
  // stays in sync. Heal is clamped to hpMax; damage can dip below 0
  // (death-save territory). Triggers a concentration-save toast on damage.
  _applyHpDelta(i, delta, dmgType){
    const c = state.party[i]; if (!c) return;
    // If this character is in the fight, the combat tracker owns the rules.
    // It is the only side that carries death-save state — deathSaves, stable
    // and dead live on the COMBATANT — and it is the side that implements
    // massive-damage instant death and the failed save for taking damage at
    // 0 hp. This function implemented neither, so the same trap did different
    // things depending on which card the DM happened to click: 30 damage to a
    // PC on 5 of 20 killed them from the combat tracker and merely downed them
    // from the party card.
    //
    // Delegating rather than copying, because a second implementation of the
    // death rules is exactly how the two drifted apart in the first place.
    // combat._applyHpDelta already mutates this party slot for temp hp, wild
    // shape, concentration and rage, and save() runs reconcilePcHp, which
    // brings the party card's hp back in line.
    const C = panelDefs.combat;
    const ci = (typeof _findCombatantForPartyMember === 'function')
      ? _findCombatantForPartyMember(c) : -1;
    if (C && ci >= 0 && typeof C._applyHpDelta === 'function'){
      C._applyHpDelta(ci, delta, dmgType);
      save();
      if (!this._patchHp(i)) this._render();
      return;
    }
    // Out of combat there is no combatant to hold death saves, so the local
    // path stays: resistances, pools and hp, with the dying rules left to the
    // table. Adding a parallel death-save store on the party slot would be a
    // second source of truth for the same fact.
    let hpBefore = Math.max(0, c.hp || 0), hitThrough = false;
    if (delta < 0){
      let remaining = -delta; // positive amount of damage
      let typeSuffix = '';
      // Resist/immune/vulnerable math — fires whenever a type is supplied.
      // Rage extends this with bludgeoning/piercing/slashing resist while
      // c.rage is true (5e barbarian RAW). When wildshape is active the
      // beast's own resist/immune/vuln lists ALSO apply (the beast is the
      // body taking the hit). Order of priority is immune → resist → vuln.
      if (dmgType){
        const t = String(dmgType).toLowerCase();
        // Qualifier-aware and shared with the combat tracker. The old exact
        // match also meant a comma-joined entry never matched at all; see
        // sktResistApplies in js/core/utils.js. The party panel has no attack
        // -property control of its own, so it reads the combat tracker's — one
        // fight, one weapon in hand.
        const atk = (panelDefs.combat && panelDefs.combat._lastAtkProp)
          ? { [panelDefs.combat._lastAtkProp]: true } : {};
        const has = (arr) => sktAnyResistApplies(arr, t, atk);
        const ws = c.wildshape;
        const ragingBPS = c.rage && (t === 'bludgeoning' || t === 'piercing' || t === 'slashing');
        if (has(c.immunities) || has(ws?.immunities)){
          remaining = 0;
          typeSuffix = ' (' + dmgType + ' — immune' + (ws ? ' [beast]' : '') + ')';
        } else if (has(c.resistances) || has(ws?.resistances) || ragingBPS || sktStoneskin((state.combatants || []).find(x => x && x.id === c.id), t, atk.magical)){
          remaining = Math.floor(remaining / 2);
          typeSuffix = ' (' + dmgType + (ragingBPS ? ' — rage resist, ½' : has(ws?.resistances) ? ' — beast resist, ½' : ' — resisted, ½') + ')';
        } else if (has(c.vulnerabilities) || has(ws?.vulnerabilities)){
          remaining = remaining * 2;
          typeSuffix = ' (' + dmgType + ' — vulnerable, ×2' + (has(ws?.vulnerabilities) ? ' [beast]' : '') + ')';
        } else {
          typeSuffix = ' (' + dmgType + ')';
        }
      } else if (c.rage){
        // Untyped damage in rage gets no resist (we'd need the type to know
        // if it's B/P/S). Show a small reminder in the toast though.
        typeSuffix = ' (untyped — rage applies only to B/P/S)';
      }
      // Damage for the concentration check is captured HERE — after the
      // resist/immune/vulnerable math but BEFORE any pool absorbs it. Per RAW
      // you have taken the damage even when temporary hit points or a wild
      // shape's beast pool soak all of it, so the save is still owed. Reading
      // the post-absorption figure instead silently swallowed every check in
      // exactly the situation a concentrating caster is most likely to be in.
      // combat.js already does this — its comment even claims it mirrors this
      // function, which it did not.
      const damageForConc = remaining;
      // Wild Shape: damage hits the BEAST pool first. Once beast HP ≤ 0,
      // overflow drops the form and carries to druid HP (5e RAW).
      if (c.wildshape && c.wildshape.name){
        const wsHp = c.wildshape.hp || 0;
        if (wsHp > 0){
          const beastTook = Math.min(wsHp, remaining);
          c.wildshape.hp = wsHp - beastTook;
          remaining -= beastTook;
          if (typeof showToast === 'function'){
            showToast(c.name + '\'s ' + c.wildshape.name + ' took ' + beastTook + ' damage' + typeSuffix);
          }
          // Beast knocked out → revert and let overflow continue to druid.
          if (c.wildshape.hp <= 0){
            const beastName = c.wildshape.name;
            c.wildshape = null;
            if (typeof showToast === 'function'){
              showToast(beastName + ' form drops — ' + c.name + ' reverts', { alert: true });
            }
          }
        }
      }
      // Temp HP absorbs next (druid side, after beast pool is exhausted or
      // when no wildshape is active).
      const temp = c.tempHp || 0;
      if (temp > 0 && remaining > 0){
        const drain = Math.min(temp, remaining);
        c.tempHp = temp - drain;
        remaining -= drain;
      }
      const taken = Math.max(0, remaining);
      hitThrough = taken > 0;
      // Massive damage (PHB / 2024 alike): what is left after 0, at or past
      // the hit point maximum, kills outright. Measured after temp HP and a
      // beast pool soak their share, as the combat tracker does. This path
      // let a PC on 5 of 20 who took 30 from a trap between fights go down
      // and start death saves.
      // (not through a Death Ward, which keeps them at 1)
      const warded = taken > 0 && !c.dead && hpBefore > 0 && hpBefore - taken <= 0 && sktDeathWard(c, (state.combatants || []).find(x => x && x.id === c.id));
      if (taken > 0 && !warded && !c.dead && (+c.hpMax || 0) > 0 && taken - hpBefore >= +c.hpMax && sktRuleOn('massive')){
        c.dead = true; c.deathSaves = null; c.stable = false;
        if (typeof showToast === 'function') showToast('💀 ' + c.name + ' dies instantly — massive damage', { alert: true });
      }
      if (taken > 0){
        // Floor at 0. Damage that would take you below 0 sets you to 0 in 5e;
        // the excess only matters for instant death, which this tracker does
        // not model. Letting it run negative made healing a downed PC useless:
        // at -15, a 5-point Healing Word moved them to -10 and they stayed
        // down, when RAW says they wake at 5.
        c.hp = Math.max(0, (c.hp || 0) - taken);
        // (Death Ward first: it isn't a choice)
        if ((c.hp || 0) <= 0 && hpBefore > 0 && !c.dead && warded){
          c.hp = 1;
          if (typeof showToast === 'function') showToast(c.name + ' — Death Ward: up at 1 hit point, and the spell ends', { alert: true });
        }
        if ((c.hp || 0) <= 0 && hpBefore > 0 && !c.dead && sktRelentless(c)){
          c.hp = 1;
          if (typeof showToast === 'function') showToast(c.name + ' — Relentless Endurance: up at 1 hit point', { alert: true });
        }
      }
      // Rage ends when you fall unconscious (PHB). Left set, the B/P/S
      // resistance kept halving hits on a downed barbarian — the one time a
      // creature is least able to shrug anything off.
      if (c.rage && (c.hp || 0) <= 0){
        c.rage = false; c.rageRounds = null;
        if (typeof showToast === 'function') showToast(c.name + ' falls — the rage ends', { alert: true });
      }
      // Dropping to 0 is unconsciousness, and that ends concentration — there
      // is no save to make. The combat tracker has always done this; between
      // fights the card asked the downed caster for a CON save instead.
      if (c.concentration && (c.hp || 0) <= 0){
        const spell = c.concentration; c.concentration = null; c.concCheck = null;
        if (typeof showToast === 'function') showToast('🌀 ' + spell + ' ends — ' + c.name + ' is down', { alert: true });
      }
      // Concentration save reminder — 5e rule. Toast only; don't auto-roll.
      else if (c.concentration && damageForConc > 0 && sktRuleOn('concSave')){
        const dc = sktConcDc(damageForConc, c);
        // The player's phone asks them to roll it (player-app.js).
        c.concCheck = { id: uid(), dc, spell: c.concentration, at: Date.now() };
        // The DM's: the same card a fight's damage brings (it was a toast for
        // 4.5 seconds) — Roll, Kept, Lost; the phone's answer takes it away.
        if (!document.body.classList.contains('player-app') && panelDefs.combat && typeof panelDefs.combat._queueConcSave === 'function')
          panelDefs.combat._queueConcSave({ id: c.id, isPC: true, name: c.name }, dc, c.concentration, c.concCheck.id);
      }
      // Damage-type readout so the DM sees the resist/etc. applied. Report
      // what was DEALT, noting anything a pool soaked — "took 0 damage" when
      // temp HP ate a hit reads as though the attack missed.
      if (dmgType && typeof showToast === 'function'){
        const soaked = damageForConc - taken;
        showToast(c.name + ' took ' + damageForConc + ' damage' + typeSuffix
          + (soaked > 0 ? ' — ' + soaked + ' absorbed' : ''));
      }
    } else if (delta > 0){
      // Healing routes to the beast pool first while wildshape is active —
      // that's the body actually taking the spell. Druid HP is unchanged
      // unless overflow remains (rare; clamped to beast hpMax).
      // The 2014 rule: in beast form you have the beast's hit points, and
      // you return to your own number when you change back, so healing past
      // the beast's maximum is lost, not passed to the druid. (A 2024 form
      // has no beast hit points; healing goes to the druid as normal.)
      if (c.wildshape && c.wildshape.name && !c.wildshape.tempModel){
        const beastCap = c.wildshape.hpMax || c.wildshape.hp || 0;
        const before = c.wildshape.hp || 0;
        c.wildshape.hp = Math.min(beastCap, before + delta);
      } else {
        const cap = c.hpMax || c.hp || 0;
        // Heal up from 0, never from a negative. The clamp on the damage side
        // keeps new values at 0, and Math.max here repairs any character
        // already sitting on a negative HP from before that clamp existed.
        c.hp = Math.min(cap, Math.max(0, c.hp || 0) + delta);
      }
    }
    // Between fights the party slot holds the death saves (see
    // sktRollDeathSave): dropping to 0 starts them, a hit at 0 is a failed
    // save, and any healing ends them. They used to exist only in combat, so
    // a PC dropped by a trap between fights had nothing to roll.
    if ((c.hp || 0) > 0){ delete c.deathSaves; delete c.stable; delete c.dead; }
    else if (delta < 0 && !c.dead){
      if (hpBefore > 0){ c.deathSaves = { success: 0, fail: 0 }; c.stable = false; }
      else if (hitThrough){
        // Damage to a stable creature makes it start dying again: the
        // flag goes, and the hit is the first failure. Left set, the card
        // kept saying "Stable" over a recorded failure.
        c.stable = false;
        sktAddPartyDeathSave(c, 'fail', 1);
      }
    }
    save();
    // Mirror to the matching combat slot. syncPartyToCombat() repaints the
    // combat card itself (surgically where possible), so don't re-render
    // combat separately — that was the double-render that made HP ticks lag.
    syncPartyToCombat(i);
    // Surgical repaint of just this card when nothing structural changed;
    // a full party _render() re-serializes every character sheet.
    if (!this._patchHp(i)) this._render();
  },

  // Long rest applied to the whole party. 5e RAW:
  //   • HP back to max — including anyone who was down but not dead
  //   • All spell slots restored
  //   • Hit dice restored by half of TOTAL, rounded DOWN, min 1
  //   • Exhaustion -1 (2024 rules: same)
  //   • Concentration dropped, rage and wild shape end
  //   • Death-save pips and the "stable" flag cleared on the combat card
  // A character flagged DEAD is skipped entirely — a night's sleep doesn't
  // raise them, so their HP, flag and pips are all left alone for the DM to
  // resolve deliberately.
  // ─── Lowered maximum HP ─────────────────────────────────────────────────
  _reduceMaxHp(idx, amount, note){
    const c = state.party[idx]; if (!c) return false;
    const n = Math.max(0, Math.floor(+amount || 0)); if (!n) return false;
    state.party[idx] = sktReduceMaxHp(c, n, note);
    syncPartyToCombat(idx);
    save(); this._render();
    const p = state.party[idx];
    if (typeof showToast === 'function'){
      showToast(p.hpMax <= 0
        ? p.name + '\u2019s max HP is 0 — by the rules, that kills them'
        : p.name + ': max HP ' + p.hpMax + ' (normally ' + p.hpMaxNormal + ') until a long rest');
    }
    return true;
  },
  _restoreMaxHp(idx){
    const c = state.party[idx]; if (!c || typeof c.hpMaxNormal !== 'number') return false;
    state.party[idx] = sktRestoreMaxHp(c);
    syncPartyToCombat(idx);
    save(); this._render();
    if (typeof showToast === 'function') showToast(c.name + ': max HP back to ' + state.party[idx].hpMax);
    return true;
  },
  _promptReduceMaxHp(idx){
    const c = state.party[idx]; if (!c) return;
    const cid = c.id;
    showModal('Reduce max HP — ' + c.name, [
      {id:'amt',  label:'Reduce the maximum by', type:'number', value:''},
      {id:'note', label:'Cause (optional, e.g. Life Drain)', type:'text', value: c.hpMaxNote || ''},
    ], 'Reduce').then(r => {
      if (!r) return;
      const i = state.party.findIndex(p => p.id === cid);   // the list may have moved
      if (i >= 0) this._reduceMaxHp(i, r.amt, String(r.note || '').trim());
    });
  },

  // A party rest in the game log, for everyone to see when it was: who
  // rested, and who was away. Inside the rest's Undo, which takes it out again.
  _logRest(label, mark, more){
    if (typeof sktLogAdd !== 'function') return;
    const who = state.party.filter(sktWithParty).map(p => p.name);
    const away = state.party.filter(p => p && !p.foe && p.away).map(p => p.name);
    sktLogAdd({ who: 'DM', from: 'dm', kind: 'note', label, total: mark,
      text: [who.join(', '), more, away.length ? away.join(' and ') + ' away' : ''].filter(Boolean).join(' · ') });
  },
  // " Creambak is away: left out.", for a whole-party question.
  _awayWords(){
    const away = state.party.filter(p => p && !p.foe && p.away).map(p => p.name);
    return away.length ? ' ' + away.join(' and ') + (away.length > 1 ? ' are' : ' is') + ' away: left out.' : '';
  },
  _longRestAll(){
    if (!state.party.length){ showToast('No party to rest'); return; }
    if (typeof showConfirm !== 'function'){
      this._applyLongRest();
      return;
    }
    showConfirm('Long rest the whole party? HP to max, all spell slots and class resources restored, ' + sktHdRestWords(state.party.filter(sktWithParty)) + ', exhaustion −1, concentration dropped.' + this._awayWords(),
      {title:'Long rest', confirmLabel:'Rest', danger:false}).then(ok => {
        if (ok) this._applyLongRest();
      });
  },
  // Cheap inline mirror — same field copy as syncPartyToCombat() does, but
  // WITHOUT triggering a panel re-render. Use this inside batched paths
  // (long rest, short rest) so we re-render combat ONCE at the end instead
  // of N times in the loop.
  _mirrorPartyToCombatSilent(partyIdx){
    const p = state.party[partyIdx]; if (!p) return;
    // Use the canonical name-fallback lookup so combatants that were added
    // via the manual "Add Combatant" dialog (different id, same character
    // name) also get mirrored during long/short rest. The strict
    // `c.id === p.id` test missed these — syncPartyToCombat() in
    // window-manager.js falls back to a normalized-name match for exactly
    // this reason, and the silent mirror needs the same fallback to avoid
    // skipping HP/AC restore on rest.
    const ci = (typeof _findCombatantForPartyMember === 'function')
      ? _findCombatantForPartyMember(p)
      : state.combatants.findIndex(c => c.id === p.id);
    if (ci >= 0){
      state.combatants[ci] = {...state.combatants[ci], hp:p.hp, hpMax:p.hpMax, ac:p.ac,
                              hpMaxNormal:p.hpMaxNormal, hpMaxNote:p.hpMaxNote};
    }
  },

  _applyLongRest(){
    // A rest taken one fight early used to be unrecoverable: every slot,
    // hit die and point of exhaustion in the party, gone in one click.
    // Eight hours pass on the world clock too, in the same undo step.
    const clock = typeof sktAdvanceClock === 'function' && !document.body.classList.contains('player-mode');
    // (and a quest a rest moves on — the griffons' training — moves on)
    const quests = clock && typeof sktQuestsLongRest === 'function';
    const moving = quests ? sktQuestsLongRest(true) : [];
    sktUndoable('🛌 Long rest — party fully recovered' + (clock ? ' · 8 hours pass' : '') + (moving.length ? ' · ' + moving.join(' · ') : ''), () => {
      // The party's rest, not a rival's: one fighting against the party
      // (Manage Party's rivals) rests on their own card's Long rest. The short
      // rest already left them out; the long rest gave them everything back.
      state.party.forEach((c, i) => { if (sktWithParty(c)) this._longRestOne(c, i); });
      save();
      this._render();
      panelDefs.combat?._render?.();
      if (clock) sktAdvanceClock(8);
      const moved = quests ? sktQuestsLongRest() : [];
      this._logRest('Long rest', '🛌', [clock ? '8 hours pass' : ''].concat(moved).filter(Boolean).join(' · '));
    }, { keys: (typeof SKT_REST_KEYS !== 'undefined' ? SKT_REST_KEYS : SKT_UNDO_DEFAULT_KEYS).concat(['skt-gamelog-v1', 'skt-quests-v1']) });
  },

  // One character's long rest. Split out because there were TWO of these: the
  // party-wide pass here and a per-character button that set hit dice to
  // FULL, restored no spell slots or class resources, and cleared no
  // exhaustion, concentration, rage or death saves — while announcing itself
  // as a long rest. Two implementations of one rule is one too many, and the
  // shorter one was wrong in five different ways.
  _longRestOne(c, i){
    {
      this._potionsEnd(c);
      // Death-save state lives on the COMBATANT, not the party member, and
      // nothing used to clear it — so after a rest the combat card still
      // showed "⚕ Stable" with its pips filled while the party card showed a
      // recovered character. Worse, a PC flagged dead was quietly healed to
      // 1 HP by the rest while the combat card still read "💀 Dead".
      const ci = (typeof _findCombatantForPartyMember === 'function')
        ? _findCombatantForPartyMember(c) : -1;
      const combatant = ci >= 0 ? state.combatants[ci] : null;
      // A long rest does not raise the dead. Leave them exactly as they are;
      // reviving is a deliberate act (revivify, or clearing the flag by hand).
      if ((combatant && combatant.dead) || c.dead) return;
      delete c.deathSaves; delete c.stable;
      // Spells cast free from a feat or the species (Magic Initiate, Fey
      // Touched, an elf's lineage spells) come back.
      delete c.freeUsed;
      if (combatant){
        combatant.stable = false;
        combatant.deathSaves = null;
      }
      // HP to max — which is what the confirm dialog promises, and what RAW
      // gives you. A character who drops, stabilises and then sleeps eight
      // hours is not left on 1 HP; that was this function's own house rule
      // contradicting its own prompt.
      // A lowered maximum lasts "until the target finishes a long rest".
      if (typeof c.hpMaxNormal === 'number'){ c.hpMax = c.hpMaxNormal; delete c.hpMaxNormal; delete c.hpMaxNote; }
      delete c.scoreLoss;
      c.hp = c.hpMax || c.hp;
      // A 2024 human's Resourceful: "You gain Heroic Inspiration whenever you
      // finish a Long Rest." It was only a note on the sheet.
      if (((c.sheet || {}).featureList || []).some(f => f.name === 'Resourceful' && f.from === 'species' && !f.info)) c.inspiration = true;
      c.tempHp = 0;
      // Hit dice: half of TOTAL back, minimum 1. Rounded DOWN — the PHB's
      // general rule is to round down when you divide, so a level 5 character
      // regains 2, not 3. This rounded up and quietly handed every
      // odd-levelled character a spare die every night.
      // The 2024 rules give every die back.
      if (c.hitDice && c.hitDice.max) sktHdLongRest(c);
      // Magic items' uses: a lyre's spells, a tattoo's once a day, the charges
      // an imported character's wand keeps on itself. They come back at dawn.
      // A charged item regains what its own roll says (a wand's 1d6 + 1), not
      // all of them; everything else comes back whole.
      [c.inventory, c.build && c.build.items].forEach(list => (list || []).forEach(m => {
        if (!m || !m.used) return;
        const r = /(\d+d\d+(?:\s*\+\s*\d+)?)/.exec(String(m.rechargeAmount || ''));
        const spent = +m.used.c || 0;
        // Its charges wait for the roll on the sheet (see the resources below).
        if (spent && r){
          m.used = { c: spent };
          c.dawnRegain = (c.dawnRegain || []).filter(x => x.name !== m.name).concat([{ name: m.name, dice: r[1].replace(/\s+/g, ''), item: true }]);
        }
        else m.used = undefined;
        if (!m.used) delete m.used;
      }));
      // Spell slots: clear all expended counters.
      const slots = c.sheet?.spellSlots;
      if (slots){
        Object.keys(slots).forEach(k => { slots[k] = {...slots[k], expended: 0}; });
      }
      // Class resources: everything back to full. Nothing restored these at
      // all, so Rage, Ki, Bardic Inspiration, Wild Shape, Channel Divinity and
      // every toggle had to be topped up by hand after each night — and the
      // short rest only ever refreshed pools with "short rest" in the name.
      // Almost every class resource in 5e recharges on a long rest, and this
      // model is for expendables: {name, type, current, max}. Anything that
      // genuinely shouldn't come back doesn't belong in it.
      if (Array.isArray(c.resources)){
        c.resources = c.resources.map(r => {
          // A magic item regains its charges at dawn by its own roll (a
          // wand's 1d6 + 1), not all of them. The roll is left for the sheet
          // (c.dawnRegain): rolled there, or the number rolled at the table
          // typed in. The rest used to roll it with nobody seeing.
          const m = r.recharge === 'dawn' && /Regains (\d+d\d+(?:\s*\+\s*\d+)?)/.exec(r.note || '');
          if (m){
            const dawn = (c.dawnRegain || []).filter(x => x.name !== r.name);
            c.dawnRegain = (+r.current || 0) < (+r.max || 0) ? dawn.concat([{ name: r.name, dice: m[1].replace(/\s+/g, '') }]) : dawn;
            if (!c.dawnRegain.length) delete c.dawnRegain;
            return r;
          }
          // (a use that never comes back: a Deck of Many Things' wish)
          if (r.recharge === 'never') return r;
          return { ...r, current: r.max ?? r.current };
        });
      }
      // Exhaustion: -1 (clamped at 0).
      c.exhaustion = Math.max(0, (+c.exhaustion || 0) - 1);
      // Concentration: dropped.
      c.concentration = null;
      // A Bardic Inspiration die held: long gone (an hour at most).
      if (c.bardicInspiration){ c.bardicInspiration = false; c.bardicFrom = null; }
      // Rage / Wild Shape: both end at any rest (rage lasts 1 minute;
      // wildshape ends at the druid's choice or when its hours expire).
      c.rage = false; c.rageRounds = null;
      c.active = null;   // the sheet's toggles (Bladesong, Mage Armor…)
      c.wildshape = null;
      // Silent mirror — one combat render at the bottom, not N.
      this._mirrorPartyToCombatSilent(i);
    }
  },

  // A potion drunk lasts an hour at most (a minute, some): a rest is past it.
  // The character is worked out again without it (its score, its resistance).
  _potionsEnd(c){
    if (!c || !c.build || !(c.build.drunk || []).length) return;
    const ed = c.build.edition || c.rules || '2024';
    const R = typeof _sktRulesReady !== 'undefined' ? _sktRulesReady[ed] : null;
    const b = JSON.parse(JSON.stringify(c.build)); delete b.drunk;
    if (!R || typeof sktComputeCharacter !== 'function'){ c.build = b; return; }
    const rec = sktComputeCharacter(b, R, c);
    Object.assign(c, rec, { id: c.id, portrait: c.portrait });
  },
  // Short rest applied to the whole party. 5e RAW: PCs spend hit dice to
  // heal. We don't auto-spend (varies wildly by player choice); instead we
  // restore Warlock-style "short rest" pact slots and recharge things like
  // Action Surge / Second Wind. For now, the simplest useful behavior:
  //   • Clear concentration (a 1-hour break drops it)
  //   • Restore any resources flagged with name containing "short rest"
  // Hit dice spending stays per-PC via the existing per-die-pip click.
  // A party short rest is one flow with the player's own: each phone opens
  // its hit-dice screen (the roll-request system, kind 'rest'), the card on
  // this screen shows who has finished, and "Finish the rest" gives the rest
  // to everyone who hasn't — without dice, which anyone without a phone can
  // still spend from their card's pips first. There used to be a party rest
  // that couldn't spend hit dice at all and a phone rest that could.
  _shortRestAll(){
    const pcs = state.party.filter(sktWithParty).map(p => p.id);
    if (!pcs.length){ showToast('No party to rest'); return; }
    if (typeof sktAskRoll !== 'function'){ this._applyShortRest(); return; }
    const r = sktAskRoll({ kind: 'rest', pcs });
    if (r && typeof showToast === 'function') showToast('💤 Short rest started — players spend hit dice on their phones; press Finish the rest when everyone is done');
  },
  // "Finish the rest" on the card: everyone who didn't finish on their phone.
  _finishShortRest(r){
    const done = new Set(Object.keys((r && r.answers) || {}).filter(id => r.answers[id].rid === r.id));
    const left = state.party.map((p, i) => ({ p, i })).filter(x => (r.pcs || []).includes(x.p.id) && !done.has(x.p.id));
    let pact = 0;
    let moved = false;
    const go = () => {
      left.forEach(x => { if (this._shortRestOne(x.p, x.i)) pact++; });
      save(); this._render(); panelDefs.combat?._render?.();
      // An hour passes — when the rest ends, not when it starts.
      if (typeof sktAdvanceClock === 'function') moved = sktAdvanceClock(1);
    };
    if (typeof sktUndoable === 'function') sktUndoable('💤 Short rest', go, { quiet: true, keys: typeof SKT_REST_KEYS !== 'undefined' ? SKT_REST_KEYS : undefined }); else go();
    if (typeof sktCloseRoll === 'function') sktCloseRoll();
    showToast('💤 Short rest done' + (left.length ? ' — finished for ' + left.map(x => x.p.name).join(', ') : '')
      + (pact ? ' · Pact Magic restored' : '') + (moved ? ' · an hour passes' : ''), typeof sktUndo === 'function' ? { action: { label: 'Undo', run: sktUndo } } : undefined);
  },
  _applyShortRest(){
    let pactRestored = 0;
    sktUndoable('💤 Short rest', () => {
      state.party.forEach((c, i) => { if (sktWithParty(c) && this._shortRestOne(c, i)) pactRestored++; });
      save();
      this._render();
      panelDefs.combat?._render?.();
      this._logRest('Short rest', '💤', '');
    }, { quiet: true, keys: SKT_UNDO_DEFAULT_KEYS.concat(['skt-gamelog-v1']) });
    showToast('💤 Short rest — concentration dropped, short-rest resources refreshed'
      + (pactRestored ? ' · Pact Magic slots restored' : ''),
      { action: { label: 'Undo', run: sktUndo } });
  },
  // One character's short rest (everything but the hit dice, which are spent
  // one at a time). Shared with the player's phone. Returns whether Pact
  // Magic slots came back. Does not save — the caller does, once.
  _shortRestOne(c, i){
    let pactRestored = false;
    this._potionsEnd(c);
    delete c.scoreLoss;   // (a shadow's drain: "until the target finishes a short or long rest")
    // Magic items' uses that come back on a short rest: a rune's "once per
    // short or long rest", an item's spells "per rest".
    [c.inventory, c.build && c.build.items].forEach(list => (list || []).forEach(m => {
      if (!m || !m.used) return;
      Object.keys(m.used).forEach(k => { if (/^(sr|spr|rest):/.test(k)) delete m.used[k]; });
      if (!Object.keys(m.used).length) delete m.used;
    }));
    c.concentration = null;
    // A Bardic Inspiration die held lasts an hour (2014: ten minutes): gone
    // after a rest. It stayed for good.
    if (c.bardicInspiration){ c.bardicInspiration = false; c.bardicFrom = null; }
    // A free cast that comes back on a short rest too (Aberrant Dragonmark).
    if (c.freeUsed){
      const sh = c.sheet || {};
      const short = new Set([].concat(...(sh.featSpells || []).map(g => g.short || []), (sh.speciesSpells && sh.speciesSpells.short) || []));
      Object.keys(c.freeUsed).forEach(n => { if (short.has(n)) delete c.freeUsed[n]; });
      if (!Object.keys(c.freeUsed).length) delete c.freeUsed;
    }
    // A rage lasts 1 minute; an hour's rest is well past that. Only the LONG
    // rest cleared it — and the long rest's own comment claims "rage and
    // wild shape end at any rest", which was true of one of the two rests.
    c.rage = false; c.rageRounds = null;
    // The sheet's toggles: an hour is past all but Mage Armor's, Aid's and Death Ward's eight.
    if (c.active){ const a = {}; ['Mage Armor', 'Aid', 'Aid:opt', 'Death Ward'].forEach(k => { if (c.active[k]) a[k] = c.active[k]; }); c.active = Object.keys(a).length ? a : null; }
    if (c.wildshape) c.wildshape = null;
    // What comes back on a short rest. A character from the builder says so
    // on each pool: recharge 'short' refills it (Action Surge, Focus Points,
    // a Battle Master's dice), 'short-one' gives back one use (2024 Channel
    // Divinity, Wild Shape, Second Wind). An imported character has no such
    // field: the feature's name and the edition say (_rechargeOf), or a pool
    // named "… (short rest)".
    if (Array.isArray(c.resources)){
      c.resources = c.resources.map(r => {
        const rc = this._rechargeOf(c, r);
        if (rc === 'short' || rc === 'turn') return {...r, current: r.max ?? r.current};
        if (rc === 'short-one') return {...r, current: Math.min(r.max, (r.current || 0) + 1)};
        return r;
      });
      // Sorcerous Restoration: "when you finish a Short Rest, you can regain
      // expended Sorcery Points" — half the sorcerer level (2014: 4) — once a
      // long rest. The rest took it for nobody; the player had to know to.
      // (2014's, at 20th level, is 4 on every short rest, no use to spend)
      const sr = c.resources.find(r => r && r.name === 'Sorcerous Restoration'), sp = c.resources.find(r => r && r.name === 'Sorcery Points');
      const sr14 = this._rulesOf(c) === '2014' && (((c.sheet || {}).featureList) || []).some(f => f && f.name === 'Sorcerous Restoration' && !f.info);
      if (sp && (+sp.current || 0) < (+sp.max || 0)){
        if (sr14) sp.current = Math.min(+sp.max, (+sp.current || 0) + 4);
        else if (sr && (+sr.current || 0) > 0){
          sp.current = Math.min(+sp.max, (+sp.current || 0) + Math.max(1, Math.floor((this._classLevel(c, 'sorcerer') || +c.level || 1) / 2)));
          sr.current = (+sr.current || 0) - 1;
        }
      }
    }
    // Warlock Pact Magic is the one kind of spell slot that comes back on a
    // SHORT rest, and nothing restored it — a warlock had to refund every
    // pip by hand after each fight, or quietly play down a slot.
    //
    // Restricted to a PURE warlock on purpose. There is no marker in the
    // sheet distinguishing a pact slot from an ordinary one, so on a
    // "Warlock/Sorcerer" the same map holds both and refilling all of them
    // would hand back the sorcerer's slots too. A multiclass warlock still
    // refunds pips by hand, which is what happens today.
    // A built character's slots say which are Pact Magic (pact: true, or
    // how many of that level's slots, for a multiclass warlock whose pact
    // slots share a level with the other class's). Those come back and the
    // rest don't — on a Warlock 3 / Sorcerer 2 this refilled the sorcerer's
    // slots too, and on a Paladin / Warlock it gave nothing back. Spent
    // slots at a shared level are taken to be the pact ones first.
    const cls = String(c.cls || '').trim().toLowerCase();
    const marked = c.sheet && c.sheet.spellSlots && Object.values(c.sheet.spellSlots).some(s => s && s.pact);
    if (marked){
      const slots = {}; let changed = false;
      Object.keys(c.sheet.spellSlots).forEach(k => {
        const s = c.sheet.spellSlots[k]; slots[k] = s;
        if (!s || !s.pact || !(s.expended > 0)) return;
        const n = s.pact === true ? (+s.total || 0) : (+s.pact || 0);
        slots[k] = {...s, expended: Math.max(0, (+s.expended || 0) - n)}; changed = true;
      });
      if (changed){ c.sheet = {...c.sheet, spellSlots: slots}; pactRestored = true; }
    }
    else if (cls === 'warlock' && !((c.sheet || {}).classLevels || []).some(x => x && x.cls && String(x.cls).toLowerCase() !== 'warlock') && c.sheet && c.sheet.spellSlots){
      const slots = {};
      let changed = false;
      Object.keys(c.sheet.spellSlots).forEach(k => {
        const s = c.sheet.spellSlots[k];
        if ((s.expended || 0) > 0) changed = true;
        slots[k] = {...s, expended: 0};
      });
      if (changed){ c.sheet = {...c.sheet, spellSlots: slots}; pactRestored = true; }
    }
    this._mirrorPartyToCombatSilent(i);
    return pactRestored;
  },

  // Render the "Last roll" strip + optional history (last 4 prior rolls).
  // Storage: this._rollHistory[c.id] is an array of up to 5 results with
  // index 0 = most recent. Older rolls reveal via a small ▼ disclosure
  // anchored on the strip. Returns '' if the character hasn't rolled yet.
  _renderLastRoll(c){
    const list = (this._rollHistory && this._rollHistory[c.id]) || [];
    if (!list.length) return '';
    const showHistory = !!(this._historyOpen && this._historyOpen[c.id]);
    const renderOne = (r, isCurrent) => {
      const modText = (r.mod >= 0 ? '+' : '') + r.mod;
      const modeChip = r.mode === 'adv' ? '<span class="roll-chip adv">ADV</span>'
                      : r.mode === 'dis' ? '<span class="roll-chip dis">DIS</span>'
                      : '';
      const dice = r.rolls.map((x, di) =>
        `<span class="roll-die${di === r.kept ? ' kept' : ' dropped'}${x === 20 ? ' crit' : x === 1 ? ' fumble' : ''}">${x}</span>`
      ).join('');
      const status = r.autoFail ? '<span class="roll-status fumble">Fails</span>'
                    : r.crit ? '<span class="roll-status crit">CRIT 20!</span>'
                    : r.fumble ? '<span class="roll-status fumble">Nat 1</span>'
                    : '';
      const dmgBlock = r.damage
        ? `<span class="roll-dmg ${r.crit?'crit':''}" title="${esc(r.damage.breakdown)}">
            <span class="roll-dmg-icon">⚔</span>
            <span class="roll-dmg-total">${r.damage.total}</span>${r.damage.type?`<span class="roll-dmg-type">${esc(r.damage.type)}</span>`:''}
           </span>`
        : '';
      return `<div class="roll-strip ${isCurrent?'current':'history'} ${r.crit?'crit':''}${r.fumble?' fumble':''}">
        <span class="roll-label">${esc(r.label || 'Roll')}</span>
        ${modeChip}
        <span class="roll-dice">${dice}</span>
        <span class="roll-eq">${modText}</span>
        <span class="roll-total">${r.total}</span>
        ${dmgBlock}
        ${status}
      </div>`;
    };
    const cur = list[0];
    const prior = list.slice(1);
    const toggleBtn = prior.length
      ? `<button class="roll-history-toggle" data-act="roll-history-toggle" data-cid="${esc(c.id)}" title="${showHistory?'Hide':'Show'} the last ${prior.length} roll${prior.length===1?'':'s'}">${showHistory?'▲':'▼'} ${prior.length} prior</button>`
      : '';
    let priorHtml = '';
    if (showHistory && prior.length){
      priorHtml = '<div class="roll-history-list">' + prior.map(r => renderOne(r, false)).join('') + '</div>';
    }
    return `<div class="roll-history-wrap">
      ${renderOne(cur, true)}
      ${toggleBtn}
      ${priorHtml}
    </div>`;
  },

  // Persist a roll result + keep up to 5 most-recent per character. New
  // entries push to the front (index 0); older drop off the tail.
  // A roll a player made on their sheet or phone arrives with the party
  // record. Shown once, as it arrives — not the ones already there when the
  // page opened.
  _announceRolls(){
    if (document.body.classList.contains('player-mode')) return;
    if (!this._rollsSeen){ this._rollsSeen = {}; (state.party || []).forEach(c => { this._rollsSeen[c.id] = ((c.rolls || [])[0] || {}).at || 0; }); return; }
    (state.party || []).forEach(c => {
      const seen = this._rollsSeen[c.id] || 0;
      const fresh = (c.rolls || []).filter(r => r.at > seen && r.from === 'player').reverse();
      if ((c.rolls || [])[0]) this._rollsSeen[c.id] = Math.max(seen, c.rolls[0].at || 0);
      // The Game Log window, when open, already shows each one as it lands.
      const logOpen = panelDefs.gamelog && panelDefs.gamelog._body;
      if (!logOpen) fresh.forEach(r => { if (typeof showToast === 'function') showToast('🎲 ' + c.name + ' — ' + r.label + ': ' + r.text); });
    });
  },

  // A roll from the card's ⋯ Roll menu: the sheet's own d20 (what's on the
  // character counts — Poisoned, exhaustion, Rage, Bless), kept where the
  // sheet keeps it (the Game Log, the player's phone). Initiative goes into
  // the fight when they're in it.
  _cardRoll(cid, x, pick, table){
    const c = (state.party || []).find(p => p.id === cid); if (!c || !x) return;
    const r = typeof sktRollD20For === 'function'
      ? sktRollD20For(c, x.label, x.mod, x.kind, pick || 'normal', table)
      : this._rollD20(x.mod, { mode: pick || 'normal', label: x.label });
    const kept = r.rolls.length > 1 ? (r.mode === 'adv' ? (r.rolls[0] >= r.rolls[1] ? 0 : 1) : (r.rolls[0] <= r.rolls[1] ? 0 : 1)) : 0;
    const plain = typeof csRollPlain === 'function' ? csRollPlain(r) : r.label + ': ' + r.total;
    if (typeof sktKeepRoll === 'function') sktKeepRoll(c, plain.replace(/^[^:]*: /, ''), r);
    if (x.kind === 'init'){
      const co = (state.combatants || []).find(y => y && y.id === cid);
      if (co){ co.initiative = r.total; save(); panelDefs.combat?._render?.(); }
    }
    this._setLastRoll(c, Object.assign({}, r, { kept }));
    // Why it rolled the way it did (Poisoned: disadvantage; exhaustion −4).
    if (r.why && typeof showToast === 'function') showToast('🎲 ' + c.name + ' — ' + (r.autoFail ? r.label + ': fails' : plain));
  },
  // "Passive Perception 15", "…Investigation 12", "…Insight 13", each with
  // why it's up or down when something on the character moves it.
  _passiveLines(c){
    return [['perception', 'Perception'], ['investigation', 'Investigation'], ['insight', 'Insight']].map(([k, n]) => {
      const p = sktPassive(c, k); if (!p) return '';
      return 'Passive ' + n + ' ' + p.value + (p.adj ? ' (' + (p.adj > 0 ? '+5 ' : '−5 ') + p.why + ')' : '');
    }).filter(Boolean);
  },
  _setLastRoll(c, result){
    if (!this._rollHistory) this._rollHistory = {};
    const list = this._rollHistory[c.id] || [];
    list.unshift(result);
    if (list.length > 5) list.length = 5;
    this._rollHistory[c.id] = list;
    // Back-compat: keep _lastRoll[c.id] pointing at the most recent.
    if (!this._lastRoll) this._lastRoll = {};
    this._lastRoll[c.id] = result;
    this._render();
  },

  // The player's latest roll, on one quiet line, for half an hour (the Game
  // Log's break between sessions): the few before it and the dice are in the
  // tooltip, and a click opens the Game Log.
  _playerRollsHtml(c){
    const rs = (c.rolls || []).filter(r => r.from === 'player' && Date.now() - (r.at || 0) < 30 * 60 * 1000).slice(0, 4);
    if (!rs.length) return '';
    const at = t => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const tip = rs.map(r => at(r.at) + '  ' + r.label + ': ' + (r.text || r.total)).join('\n') + '\n\nClick for the Game Log';
    const r = rs[0];
    return '<button class="char-prolls" data-act="open-log" title="' + esc(tip) + '">'
      + '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-dice"/></svg>'
      + '<span class="char-proll-l">' + esc(r.label) + '</span><b>' + esc(String(r.total)) + '</b></button>';
  },

  // "2 to choose" on a card: the open choices on that character's sheet.
  _todoChip(c){
    if (!c || !c.build || c.foe || typeof cbTodoFor !== 'function' || typeof _sktRulesReady === 'undefined') return '';
    const ed = (c.build.edition || c.rules) === '2014' ? '2014' : '2024', R = _sktRulesReady[ed];
    // (the rules aren't loaded on the DM's screen until a sheet opens: load
    // them once, quietly, and draw the cards again)
    if (!R){ this._todoLoad = this._todoLoad || {}; if (!this._todoLoad[ed] && typeof sktRulesLoad === 'function'){ this._todoLoad[ed] = true; sktRulesLoad(ed).then(() => { if (this._body) this._render(); }, () => {}); } return ''; }
    const t = cbTodoFor(c.build, R, c); if (!t || !t.length) return '';
    return '<span class="char-lvlready char-todo" title="' + esc('Waiting on the player, from their sheet: ' + t.map(x => x.what).join('; ')) + '">' + t.length + ' to choose</span>';
  },
  _iconPicker(i){
    return '<div class="icon-picker" data-picker="'+i+'">'
      +'<button class="icon-upload-btn" data-act="upload-icon" data-idx="'+i+'" title="Upload custom image">📷</button>'
      +PARTY_ICONS.map(ic=>'<button data-act="set-icon" data-idx="'+i+'" data-icon="'+ic+'">'+ic+'</button>').join('')
      +'</div>';
  },

  // Modal to manage the list of inspiration award reasons. Reasons are stored
  // in state.settings.inspirationReasons and synced via the workspace key.
  _manageInspirationReasons(){
    if (!state.settings.inspirationReasons) state.settings.inspirationReasons = [];
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const renderList = () => state.settings.inspirationReasons.map((r,i) =>
      `<div class="qn-row"><input class="qn-input" data-i="${i}" value="${esc(r)}"><button class="btn icon-btn danger" data-rm="${i}" title="Remove">×</button></div>`
    ).join('') || '<div style="color:var(--text-muted);font-size:var(--fs-sm);padding:8px 0">No reasons yet — add one below.</div>';
    const renderModal = () => {
      backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="min-width:340px">
        <h3>Inspiration Award Reasons</h3>
        <p style="color:var(--text-muted);font-size:var(--fs-sm);margin:0 0 10px">Right-click the Heroic Inspiration toggle on a party card to pick from this list. Award reasons are reminders for you — they show up as a toast when used.</p>
        <div class="qn-list">${renderList()}</div>
        <div class="qn-add-row">
          <input class="qn-add-input" placeholder="New reason (e.g. Saved an NPC)" autocomplete="off">
          <button class="btn primary" id="qn-add-btn">+ Add</button>
        </div>
        <div class="modal-actions" style="margin-top:14px">
          <button class="btn" id="qn-done">Done</button>
        </div>
      </div>`;
      wire();
    };
    const wire = () => {
      backdrop.querySelectorAll('input.qn-input').forEach(inp => inp.addEventListener('change', e => {
        const i = +e.target.dataset.i;
        const v = String(e.target.value).trim();
        if (!v) state.settings.inspirationReasons.splice(i,1);
        else    state.settings.inspirationReasons[i] = v;
        save();
        renderModal();
      }));
      backdrop.querySelectorAll('[data-rm]').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation();
        state.settings.inspirationReasons.splice(+btn.dataset.rm, 1);
        save();
        renderModal();
      }));
      const addInp = backdrop.querySelector('.qn-add-input');
      const addBtn = backdrop.querySelector('#qn-add-btn');
      const doAdd = () => {
        const v = String(addInp.value).trim();
        if (!v) return;
        if (state.settings.inspirationReasons.includes(v)){ addInp.value=''; return; }
        state.settings.inspirationReasons.push(v);
        save();
        renderModal();
        backdrop.querySelector('.qn-add-input')?.focus();
      };
      addBtn.addEventListener('click', doAdd);
      addInp.addEventListener('keydown', e => { if (e.key==='Enter'){ e.preventDefault(); doAdd(); } });
      backdrop.querySelector('#qn-done').addEventListener('click', () => backdrop.remove());
    };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target===backdrop) backdrop.remove(); });
    setTimeout(() => backdrop.querySelector('.qn-add-input')?.focus(), 30);
  },

  // Manage Party: table modal with inline editing of every character's core stats.
  _openManageParty(){
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const cols = [
      {key:'name',  label:'NAME',        type:'text',   w:160},
      {key:'hp',    label:'HP',          type:'number', w:60},
      {key:'hpMax', label:'MAX HP',      type:'number', w:70},
      {key:'ac',    label:'AC',          type:'number', w:55},
      {key:'init',  label:'INIT',        type:'number', w:55},
      {key:'spd',   label:'SPD',         type:'number', w:55},
      {key:'pp',    label:'PP',          type:'number', w:55},
      {key:'resources',   label:'RESOURCES',   type:'resources', w:180},
      {key:'inspiration', label:'INSPIRATION', type:'bool',      w:90},
    ];
    const resSummary = c => {
      const rs = c.resources || [];
      if (!rs.length) return '<span class="mp-res-empty">+ Add</span>';
      return rs.map(r => r.type === 'toggle'
        ? `<span class="mp-res-chip">${esc(sktResLabel(c, r.name))} ${r.current?'✓':'—'}</span>`
        : `<span class="mp-res-chip">${esc(sktResLabel(c, r.name))} ${r.current}/${r.max}</span>`
      ).join(' ');
    };
    const renderRows = () => state.party.map((c,i) => {
      const cells = cols.map(col => {
        if (col.type === 'bool'){
          return `<td class="mp-cell mp-cell-bool"><button class="mp-bool ${c[col.key]?'on':''}" data-act="mp-bool" data-i="${i}" data-k="${col.key}">${c[col.key]?'Yes':'No'}</button></td>`;
        }
        if (col.type === 'resources'){
          return `<td class="mp-cell mp-cell-resources" data-act="mp-res" data-i="${i}" title="Click to edit resources">${resSummary(c)}</td>`;
        }
        const v = c[col.key]==null?'':c[col.key];
        return `<td class="mp-cell"><input class="mp-input" type="${col.type}" data-i="${i}" data-k="${col.key}" value="${esc(String(v))}"></td>`;
      }).join('');
      return `<tr>
        <td class="mp-cell mp-cell-icon">${renderIcon(sktPcIcon(c), c.name)}</td>
        ${cells}
        <td class="mp-cell mp-cell-details"><button class="btn icon-btn" data-act="mp-details" data-i="${i}" title="Edit class, level, race, abilities, hit dice">${ICO('i-pencil')}</button></td>
        <td class="mp-cell mp-cell-del"><button class="btn icon-btn danger" data-act="mp-del" data-i="${i}" title="Remove character">${ICO('i-trash')}</button></td>
      </tr>`;
    }).join('');
    const renderModal = () => {
      backdrop.innerHTML = `<div class="modal mp-modal" role="dialog" aria-modal="true">
        <div class="rh rh-n"  data-rh="n"></div>
        <div class="rh rh-s"  data-rh="s"></div>
        <div class="rh rh-e"  data-rh="e"></div>
        <div class="rh rh-w"  data-rh="w"></div>
        <div class="rh rh-ne" data-rh="ne"></div>
        <div class="rh rh-nw" data-rh="nw"></div>
        <div class="rh rh-se" data-rh="se"></div>
        <div class="rh rh-sw" data-rh="sw"></div>
        <div class="mp-head">
          <h3 style="margin:0">Manage Party</h3>
          <button class="btn icon-btn" data-act="mp-close" title="Close">×</button>
        </div>
        <div class="mp-table-wrap">
          <table class="mp-table">
            <thead><tr>
              <th></th>
              ${cols.map(col => `<th style="min-width:${col.w}px">${col.label}</th>`).join('')}
              <th></th>
              <th></th>
            </tr></thead>
            <tbody>${renderRows()}</tbody>
          </table>
        </div>
        <div class="mp-foot">
          <span class="mp-count">${state.party.length} member${state.party.length===1?'':'s'}</span>
          <button class="btn primary" data-act="mp-add">+ Add a character…</button>
          <button class="btn" data-act="mp-add-foe" title="A character with a full sheet who fights AGAINST the party — a rival adventurer, a boss built on class levels, a duplicate of a player. Same editor and the same PDF import as a party member; the players never see it.">+ Add Rival</button>
        </div>
      </div>`;
      wire();
    };
    const wire = () => {
      backdrop.querySelectorAll('input.mp-input').forEach(inp => {
        inp.addEventListener('change', e => {
          const i = +e.target.dataset.i, k = e.target.dataset.k;
          const c = state.party[i]; if (!c) return;
          let v = e.target.value;
          if (e.target.type === 'number') v = v === '' ? 0 : Number(v);
          state.party[i] = {...c, [k]: v};
          save();
          this._render();
        });
      });
      backdrop.querySelectorAll('[data-act="mp-bool"]').forEach(btn => btn.addEventListener('click', e => {
        const i = +e.currentTarget.dataset.i, k = e.currentTarget.dataset.k;
        const c = state.party[i]; if (!c) return;
        state.party[i] = {...c, [k]: !c[k]};
        save();
        this._render();
        renderModal();
      }));
      backdrop.querySelectorAll('[data-act="mp-res"]').forEach(td => td.addEventListener('click', e => {
        const i = +e.currentTarget.dataset.i;
        this._openResourcesEditor(i, () => renderModal());
      }));
      backdrop.querySelectorAll('[data-act="mp-details"]').forEach(btn => btn.addEventListener('click', e => {
        const i = +e.currentTarget.dataset.i;
        this._openCharDetailsEditor(i, () => renderModal());
      }));
      backdrop.querySelectorAll('[data-act="mp-del"]').forEach(btn => btn.addEventListener('click', e => {
        const i = +e.currentTarget.dataset.i;
        const c = state.party[i]; if (!c) return;
        showConfirm(`Remove ${c.name}?`, {title:'Remove character', confirmLabel:'Remove'}).then(ok => {
          if (!ok) return;
          sktUndoable('Removed ' + c.name, () => {
            state.party.splice(i,1);
            save();
            this._render();
            renderModal();
          });
        });
      }));
      // The same chooser as the window menu, so a member can be built or
      // imported from here as well as added blank. A blank one brings you
      // back here, where its row is to be filled in.
      backdrop.querySelector('[data-act="mp-add"]')?.addEventListener('click', () => { backdrop.remove(); this._addCharacter({ fromManage: true }); });
      backdrop.querySelector('[data-act="mp-add-foe"]')?.addEventListener('click', () => { backdrop.remove(); this._addCharacter({ foe: true, fromManage: true }); });
      backdrop.querySelector('[data-act="mp-close"]')?.addEventListener('click', () => backdrop.remove());
      this._wireMpResize();
    };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target===backdrop) backdrop.remove(); });
  },

  // 8-direction edge/corner resize for the Manage Party modal. Unlike the
  // built-in CSS `resize:both` (corner only), these handles let the user
  // pull from any edge or corner. Applies width/height inline; the modal's
  // flex centering keeps it visually centered while resizing.
  _wireMpResize(){
    const modal = document.querySelector('.mp-modal');
    if (!modal) return;
    const MIN_W = 520, MIN_H = 280;
    let rs = null;
    const onDown = e => {
      const handle = e.target.closest('[data-rh]');
      if (!handle || !modal.contains(handle)) return;
      e.preventDefault(); e.stopPropagation();
      const r = modal.getBoundingClientRect();
      rs = { dir: handle.dataset.rh, sx: e.clientX, sy: e.clientY, w: r.width, h: r.height };
    };
    const onMove = e => {
      if (!rs) return;
      const dx = e.clientX - rs.sx, dy = e.clientY - rs.sy;
      let w = rs.w, h = rs.h;
      // Centered modal: dragging east OR west grows/shrinks symmetrically by
      // 2× the cursor delta so the cursor stays under the dragged edge.
      if (rs.dir.includes('e')) w = rs.w + dx * 2;
      if (rs.dir.includes('w')) w = rs.w - dx * 2;
      if (rs.dir.includes('s')) h = rs.h + dy * 2;
      if (rs.dir.includes('n')) h = rs.h - dy * 2;
      w = Math.max(MIN_W, Math.min(window.innerWidth  - 20, w));
      h = Math.max(MIN_H, Math.min(window.innerHeight - 20, h));
      modal.style.width  = w + 'px';
      modal.style.height = h + 'px';
    };
    const onUp = () => { rs = null; };
    modal.addEventListener('mousedown', onDown);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    // Clean up the document-level listeners when the modal closes. The
    // backdrop is removed via .remove() — observe its removal to detach.
    const obs = new MutationObserver(() => {
      if (!document.body.contains(modal)){
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        obs.disconnect();
      }
    });
    obs.observe(document.body, { childList:true, subtree:true });
  },

  // Per-character resources editor (popup over Manage Party).
  _openResourcesEditor(i, onClose){
    const c = state.party[i]; if (!c) return;
    if (!c.resources) c.resources = [];
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const renderRows = () => (c.resources.length
      ? c.resources.map((r, ri) => `
          <div class="mp-res-row">
            <input class="mp-input mp-res-name" data-ri="${ri}" data-k="name" value="${esc(r.name||'')}" placeholder="Name">
            <select class="mp-input" data-ri="${ri}" data-k="type" style="width:90px">
              <option value="pool"${r.type==='pool'?' selected':''}>Pool</option>
              <option value="toggle"${r.type==='toggle'?' selected':''}>Toggle</option>
            </select>
            ${r.type==='toggle'
              ? `<button class="mp-bool ${r.current?'on':''}" data-rk-toggle="${ri}">${r.current?'On':'Off'}</button>`
              : `<input class="mp-input" type="number" data-ri="${ri}" data-k="current" value="${r.current}" style="width:60px">
                 <span style="color:var(--text-dim)">/</span>
                 <input class="mp-input" type="number" data-ri="${ri}" data-k="max" value="${r.max}" style="width:60px">`}
            <button class="btn icon-btn danger" data-rm="${ri}" title="Remove resource">×</button>
          </div>`).join('')
      : '<div style="color:var(--text-muted);font-size:var(--fs-sm);padding:8px 0">No resources yet — add one below.</div>');
    const renderModal = () => {
      backdrop.innerHTML = `<div class="modal mp-edit-modal" role="dialog" aria-modal="true">
        <div class="mp-head"><h3 style="margin:0">Resources — ${esc(c.name)}</h3><button class="btn icon-btn" data-close>×</button></div>
        <div class="mp-edit-body"><div class="mp-res-list">${renderRows()}</div>
          <div style="margin-top:10px"><button class="btn primary" data-add>+ Add resource</button></div>
        </div>
        <div class="mp-foot"><span></span><button class="btn" data-close>Done</button></div>
      </div>`;
      wire();
    };
    const wire = () => {
      backdrop.querySelectorAll('input.mp-input,select.mp-input').forEach(el => el.addEventListener('change', e => {
        const ri = +e.target.dataset.ri, k = e.target.dataset.k;
        const r = c.resources[ri]; if (!r) return;
        let v = e.target.value;
        if (e.target.type === 'number') v = v === '' ? 0 : Number(v);
        r[k] = v;
        if (k === 'type'){
          if (v === 'toggle'){ r.current = r.current ? 1 : 0; r.max = 1; }
          else if (!r.max) { r.max = 1; r.current = Math.min(r.current, r.max); }
        }
        if (k === 'max') r.current = Math.min(r.current, r.max);
        save();
        this._render();
        renderModal();
      }));
      backdrop.querySelectorAll('[data-rk-toggle]').forEach(btn => btn.addEventListener('click', e => {
        const ri = +e.currentTarget.dataset.rkToggle;
        const r = c.resources[ri]; if (!r) return;
        r.current = r.current ? 0 : 1;
        save(); this._render(); renderModal();
      }));
      backdrop.querySelectorAll('[data-rm]').forEach(btn => btn.addEventListener('click', e => {
        const ri = +e.currentTarget.dataset.rm;
        c.resources.splice(ri, 1);
        save(); this._render(); renderModal();
      }));
      backdrop.querySelector('[data-add]').addEventListener('click', () => {
        c.resources.push({name:'New Resource', type:'pool', current:1, max:1});
        save(); this._render(); renderModal();
      });
      backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    };
    const close = () => { backdrop.remove(); if (onClose) onClose(); };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target===backdrop) close(); });
  },

  // Per-character details editor: class, level, race, background, abilities, hit dice.
  _openCharDetailsEditor(i, onClose){
    // `let`, not const: the attack editor replaces state.party[i] wholesale
    // (the panel's copy-on-write idiom) and the modal has to re-read it or it
    // would keep rendering the pre-edit object.
    let c = state.party[i]; if (!c) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const abKeys = [['str','STR'],['dex','DEX'],['con','CON'],['int','INT'],['wis','WIS'],['cha','CHA']];
    const renderModal = () => {
      const ab = c.abilities || {};
      const hd = c.hitDice;
      // Same array a PDF import fills, deliberately. A second list of weapons
      // would mean an imported character and a hand-entered one behaved
      // differently everywhere that reads them — the card, and the Turn View.
      const atks = (c.sheet && Array.isArray(c.sheet.attacks)) ? c.sheet.attacks : [];
      backdrop.innerHTML = `<div class="modal mp-edit-modal" role="dialog" aria-modal="true">
        <div class="mp-head"><h3 style="margin:0">Edit details — ${esc(c.name)}</h3><button class="btn icon-btn" data-close>×</button></div>
        <div class="mp-edit-body">
          <div class="mp-edit-section">
            <div class="mp-edit-grid">
              <label>Class<input class="mp-input" data-k="cls" value="${esc(c.cls||'')}" placeholder="Fighter, Wizard, …"></label>
              <label class="mp-side-row" title="A rival has the same sheet as a party member but fights against them: they provoke opportunity attacks from the party rather than alongside it, they are badged as an enemy in the tracker, and they never appear in the player view.">
                <input type="checkbox" data-k-foe ${c.foe ? 'checked' : ''}>
                <span>Rival — fights against the party</span></label>
              <label>Subclass<input class="mp-input" data-k="subclass" value="${esc(c.subclass||'')}" placeholder="Battle Master, Evocation, …"></label>
              <label>Level<input class="mp-input" type="number" data-k="level" value="${c.level==null?'':c.level}"></label>
              <label>Race<input class="mp-input" data-k="race" value="${esc(c.race||'')}" placeholder="Human, High Elf, …"></label>
              <label>Background<input class="mp-input" data-k="background" value="${esc(c.background||'')}"></label>
              <label>Feats<input class="mp-input" data-featlist value="${esc((c.feats||[]).join(', '))}"
                placeholder="Defensive Duelist, War Caster"
                title="Comma separated. Feats that grant a reaction are offered in the Turn View."></label>
            </div>
          </div>
          <div class="mp-edit-section">
            <div class="mp-edit-section-head">Abilities</div>
            <div class="mp-ability-grid">
              ${abKeys.map(([k,lbl]) => `<label>${lbl}<input class="mp-input" type="number" data-ak="${k}" value="${ab[k]==null?'':ab[k]}"></label>`).join('')}
            </div>
          </div>
          <div class="mp-edit-section">
            <div class="mp-edit-section-head">Attacks</div>
            ${(atks.length ? atks.map((a, ai) => `
              <div class="mp-atk-row">
                <label>Name<input class="mp-input" data-atk="${ai}" data-af="name" value="${esc(a.name||'')}" placeholder="Longsword"></label>
                <label>To hit<input class="mp-input" data-atk="${ai}" data-af="atkBonus" value="${esc(a.atkBonus||'')}" placeholder="+7"></label>
                <label>Damage<input class="mp-input" data-atk="${ai}" data-af="damage" value="${esc(a.damage||'')}" placeholder="1d8+3 slashing"></label>
                <button class="btn icon-btn" data-atk-rm="${ai}" title="Remove ${esc(a.name||'this attack')}">×</button>
              </div>`).join('')
              : `<div class="sheet-empty">No attacks yet. A PDF import fills these in; otherwise add them here
                   and they become one-click rolls on the card and in the Turn View.</div>`)}
            <button class="btn" data-atk-add>+ Add attack</button>
          </div>
          <div class="mp-edit-section">
            <div class="mp-edit-section-head">Hit dice</div>
            ${hd
              ? `<div class="mp-edit-grid mp-edit-grid-3">
                   <label>Die type<select class="mp-input" data-hd="dieType">
                     ${['d6','d8','d10','d12'].map(d => `<option value="${d}"${(hd.dieType||'d8')===d?' selected':''}>${d}</option>`).join('')}
                   </select></label>
                   <label>Current<input class="mp-input" type="number" data-hd="current" value="${hd.current}"></label>
                   <label>Max<input class="mp-input" type="number" data-hd="max" value="${hd.max}"></label>
                 </div>`
              : `<button class="btn" data-hd-init>+ Initialize hit dice</button>`}
          </div>
        </div>
        <div class="mp-foot"><span></span><button class="btn" data-close>Done</button></div>
      </div>`;
      wire();
    };
    const wire = () => {
      // Its own handler: the generic one below reads .value, and a checkbox
      // reports "on" there whether it is ticked or not.
      const foeBox = backdrop.querySelector('[data-k-foe]');
      if (foeBox) foeBox.addEventListener('change', e => {
        const next = {...state.party[i]};
        if (e.target.checked) next.foe = true; else delete next.foe;
        state.party[i] = next;
        save(); this._render(); renderModal();
      });
      backdrop.querySelectorAll('input.mp-input[data-k],select.mp-input[data-k]').forEach(el => el.addEventListener('change', e => {
        const k = e.target.dataset.k;
        let v = e.target.value;
        if (e.target.type === 'number') v = v === '' ? 0 : Number(v);
        state.party[i] = {...state.party[i], [k]: v};
        save(); this._render();
      }));
      backdrop.querySelectorAll('[data-ak]').forEach(el => el.addEventListener('change', e => {
        const k = e.target.dataset.ak;
        const ab = {...(state.party[i].abilities || {})};
        ab[k] = e.target.value === '' ? 0 : Number(e.target.value);
        state.party[i] = {...state.party[i], abilities: ab};
        save(); this._render();
      }));
      backdrop.querySelectorAll('[data-hd]').forEach(el => el.addEventListener('change', e => {
        const k = e.target.dataset.hd;
        const hd = {...(state.party[i].hitDice || {dieType:'d8',current:0,max:0})};
        let v = e.target.value;
        if (e.target.type === 'number') v = v === '' ? 0 : Number(v);
        hd[k] = v;
        if (k === 'max') hd.current = Math.min(hd.current, hd.max);
        state.party[i] = {...state.party[i], hitDice: hd};
        save(); this._render();
      }));
      // Feats as a comma-separated list. There was no structured field for
      // them anywhere, so the Turn View had to name-match against the
      // free-text "Features and Traits" box a PDF import fills — which finds
      // nothing at all for a character entered by hand.
      backdrop.querySelector('[data-featlist]')?.addEventListener('change', e => {
        const list = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
        state.party[i] = {...state.party[i], feats: list};
        save(); this._render();
      });
      const setAtks = (fn) => {
        const cur = state.party[i];
        const sheet = {...(cur.sheet || {})};
        const list = Array.isArray(sheet.attacks) ? sheet.attacks.map(a => ({...a})) : [];
        fn(list);
        sheet.attacks = list;
        state.party[i] = {...cur, sheet};
        c = state.party[i];
        save(); this._render();
      };
      backdrop.querySelectorAll('[data-atk][data-af]').forEach(el => el.addEventListener('change', e => {
        const ai = +e.target.dataset.atk, f = e.target.dataset.af, v = e.target.value;
        setAtks(list => { if (list[ai]) list[ai][f] = v; });
      }));
      backdrop.querySelectorAll('[data-atk-rm]').forEach(el => el.addEventListener('click', e => {
        setAtks(list => list.splice(+el.dataset.atkRm, 1));
        renderModal();
      }));
      backdrop.querySelector('[data-atk-add]')?.addEventListener('click', () => {
        setAtks(list => list.push({ name:'', atkBonus:'', damage:'' }));
        renderModal();
      });
      backdrop.querySelector('[data-hd-init]')?.addEventListener('click', () => {
        const lvl = state.party[i].level || 1;
        state.party[i] = {...state.party[i], hitDice: {dieType:'d8', current:lvl, max:lvl}};
        save(); this._render(); renderModal();
      });
      backdrop.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    };
    const close = () => { backdrop.remove(); if (onClose) onClose(); };
    document.body.appendChild(backdrop);
    renderModal();
    backdrop.addEventListener('mousedown', e => { if (e.target===backdrop) close(); });
  },

  // die: which size to spend, for a multiclass character ('d10'). Without
  // one and with more than one size left, the dialog asks.
  _spendHitDie(i, die){
    const c = state.party[i]; if (!c || !c.hitDice || c.hitDice.current <= 0) return;
    const conMod = (c.abilities && typeof c.abilities.con === 'number') ? Math.floor((c.abilities.con-10)/2) : 0;
    const left = sktHdPools(c).filter(p => p.current > 0);
    const cid = c.id, idx = () => state.party.findIndex(p => p.id === cid);
    const done = r => { if (!r) return; this._render(); showToast(`Rolled ${r.roll} ${r.conMod<0?'−':'+'} ${Math.abs(r.conMod)} = ${r.heal} HP`); };
    if (!die && left.length > 1 && typeof showModal === 'function'){
      showModal('Spend a hit die — ' + c.name, [
        { id: 'die', label: 'Which die', type: 'select', value: left[0].die, options: left.map(p => ({ value: p.die, label: p.die + ' (' + p.current + ' left) ' + (conMod<0?'−':'+') + ' ' + Math.abs(conMod) + ' CON' })) },
        { id: 'n', label: 'The die rolled at the table (blank: roll it here)', type: 'number', value: '', min: 1 },
      ], 'Heal').then(v => {
        if (!v) return; const j = idx(); if (j < 0) return;
        const n = parseInt(v.n, 10);
        done(this._undoQuiet(state.party[j].name + ' spent a hit die', () => this._rollHitDie(j, n >= 1 ? n : null, v.die)));
      });
      return;
    }
    const dt = die || (left[0] || {}).die || c.hitDice.dieType || 'd8';
    const sides = _sktDieN(dt);
    showConfirm(`Spend 1 ${dt} hit die? It heals the ${dt} ${conMod<0?'−':'+'} ${Math.abs(conMod)} (CON). Rolled it at the table? Type the number on the die; leave it empty to roll here.`,
      {title:'Spend hit die', confirmLabel:'Heal', input:{ label:'The ' + dt + ' rolled', min:1, max:sides }}).then(ok => {
        if (!ok) return;
        const r = this._undoQuiet(c.name + ' spent a hit die', () => this._rollHitDie(i, typeof ok === 'number' ? ok : null, dt));
        done(r);
      });
  },
  // The roll itself, without the confirm or the repaint — the player's phone
  // spends hit dice through here too, so the two cannot heal differently.
  // Returns { roll, conMod, heal, sides } or null when there is none to spend.
  // given: the number on a die rolled at the table, in place of the app's.
  _undoQuiet(label, fn){ return typeof sktUndoable === 'function' ? sktUndoable(label, fn, { quiet: true }) : fn(); },
  // die: the size to spend ('d6'); the largest left when not given.
  // opts.noMod: the roll alone (2024 Durable's Speedy Recovery: "regain a
  // number of Hit Points equal to the roll" — no Constitution).
  _rollHitDie(i, given, die, opts){
    const c = state.party[i]; if (!c || !c.hitDice || c.hitDice.current <= 0) return null;
    const conMod = (c.abilities && typeof c.abilities.con === 'number') ? Math.floor((c.abilities.con-10)/2) : 0;
    const pools = sktHdPools(c);
    const pool = pools.find(p => p.die === die && p.current > 0) || pools.find(p => p.current > 0);
    if (!pool) return null;
    const sides = _sktDieN(pool.die);
    const roll = given >= 1 ? Math.min(sides, Math.round(given)) : sktD(sides);
    // Minimum 1, where the PHB says minimum 0. A deliberate table ruling,
    // confirmed and kept — spending a die and healing nothing is a bad
    // beat nobody enjoys. It can only differ for a character with a
    // NEGATIVE Con modifier (roll + mod <= 0), so at CON 8 on a natural 1
    // and not otherwise; every current party member is at +2 or better,
    // where it can never fire at all.
    // Recorded rather than left as a bare "house rule" note so the next
    // pass over the rest rules does not raise it again.
    // (Table rules: the house rule off — the book's minimum, 0.)
    const cm = opts && opts.noMod ? 0 : conMod;
    const heal = Math.max(sktRuleOn('hdMin1') ? 1 : 0, roll + cm);
    pool.current -= 1; sktHdSetPools(c, pools);
    // Same cap expression as the heal path in _applyHpDelta. This used
    // c.hpMax directly, so a character with no hpMax recorded got
    // Math.min(undefined, n) === NaN — their HP became NaN and the die was
    // spent anyway. Math.max(0, …) additionally heals up from a negative
    // rather than from it, for anyone saved before HP was floored at 0.
    // opts.noHeal: the die spent and rolled, nothing healed (Aberrant Surge).
    if (!(opts && opts.noHeal)){
      const cap = c.hpMax || c.hp || 0;
      c.hp = Math.min(cap, Math.max(0, c.hp || 0) + heal);
    }
    save();
    syncPartyToCombat(i);
    return { roll, conMod: cm, heal: opts && opts.noHeal ? 0 : heal, sides, die: pool.die };
  },

  // Render the hit-dice pip row when the character has imported hit dice.
  // Pips left-to-right represent current → max. Click a filled pip to spend
  // one (rolls dieType + CON modifier and adds to current HP).
  _hitDiceRow(c, i){
    const hd = c.hitDice;
    if (!hd || !hd.max) return '';
    const cur = Math.max(0, Math.min(hd.max, hd.current ?? hd.max));
    const pools = sktHdPools(c);
    // One group of pips per die size; a pip spends a die of its size.
    const groups = pools.map((p, gi) => {
      let pips = '';
      for (let n = 1; n <= p.max; n++){
        pips += `<span class="hd-pip ${n<=p.current?'filled':''}" data-act="hd-spend" data-idx="${i}" data-n="${n}"${pools.length > 1 ? ` data-die="${esc(p.die)}"` : ''} title="${n<=p.current?'Spend a ' + esc(p.die) + ' hit die':'Already spent'}"></span>`;
      }
      const one = `<span class="hd-label">${gi ? '' : ICO('i-dice') + ' '}${esc(p.die)}</span>
      <span class="hd-pips">${pips}</span>`;
      return pools.length > 1 ? `<span class="hd-group">${one}</span>` : one;
    }).join('');
    return `<div class="hd-row">
      ${pools.length > 1 ? `<span class="hd-groups">${groups}</span>` : groups}
      <span class="hd-count">${cur}/${hd.max}</span>
      <button class="btn small" data-act="hd-rest" data-idx="${i}" title="Long rest for this character: HP, slots, resources, ${sktHdRestWords([c])}">${ICO('i-moon')} Long rest</button>
    </div>`;
  },

  // Surgical HP repaint for ONE character card. Returns true if it fully
  // handled the update, false when the caller must fall back to _render().
  //
  // A full party _render() re-serializes every character sheet (~230 lines of
  // template per member) — far too expensive for an HP tick, especially since
  // the party↔combat mirror means one click used to rebuild BOTH panels.
  // Structural transitions (alive↔downed, tempHp 0↔>0) change the card's
  // markup, not just its numbers, so those still need the full path.
  _downedBadge(c, i){
    const h = sktDeathSaveHolder(c);
    if (h.dead) return '<div class="char-downed-badge dead">' + ICO('i-skull') + ' Dead</div>';
    if (h.stable) return '<div class="char-downed-badge">⚕ Stable at 0 HP</div>';
    const ds = h.deathSaves || { success: 0, fail: 0 };
    return '<button class="char-downed-badge" data-act="death-roll" data-idx="'+i+'" title="Roll a death save">' + ICO('i-skull') + ' Downed · '
      + (ds.success||0) + '/3 saves · ' + (ds.fail||0) + '/3 fails · Roll</button>';
  },

  _patchHp(i){
    const b = this._body; if (!b) return true;   // panel closed → nothing to paint
    const p = state.party[i]; if (!p) return false;
    const card = b.querySelector('[data-cidx="'+i+'"]');
    if (!card) return false;
    const wasDowned = card.classList.contains('downed');
    const isDowned  = (p.hp != null) && p.hp <= 0;
    const hadTemp   = !!card.querySelector('.hp-bar-temp');
    const hasTemp   = (p.tempHp||0) > 0;
    if (wasDowned !== isDowned || hadTemp !== hasTemp) return false;
    // Still down, but a hit at 0 HP is a failed death save, and massive
    // damage or a third failure is death: the badge's count and state change
    // while the card stays downed. It kept the old "0/3 fails" until the next
    // full render.
    if (isDowned){
      const badge = card.querySelector('.char-downed-badge');
      const html = this._downedBadge(p, i);
      if (!badge) return false;
      if (badge.outerHTML !== html) badge.outerHTML = html;
    }
    // A lowered maximum adds a marker and a bar segment: structural.
    const hadLoss = !!card.querySelector('.char-hpmax-loss');
    const loss = (typeof sktMaxHpLoss === 'function') ? sktMaxHpLoss(p) : 0;
    if (hadLoss !== !!loss) return false;
    if (loss){
      const mk = card.querySelector('.char-hpmax-loss'); if (mk) mk.textContent = '▼' + loss;
      const lb = card.querySelector('.hp-bar-lost'); if (lb) lb.style.width = this._hpBarStyle(p).lostPct + '%';
    }
    const hp = this._hpBarStyle(p);
    const wrap = card.querySelector('.hp-bar-wrap');
    const bar  = card.querySelector('.hp-bar-fill');
    const big  = card.querySelector('.char-hp-big-num');
    if (wrap) wrap.classList.toggle('hp-surplus', hp.surplus);
    if (bar){ bar.style.width = hp.pct+'%'; bar.style.background = hp.color; }
    if (big){ big.style.color = hp.color; }
    // Keep the numeric fields in step — the change may have originated in the
    // combat panel, so this card's inputs still show the pre-mirror values.
    // Skip whichever field is focused so we never fight the user's cursor.
    const act = document.activeElement;
    ['hp','hpMax','tempHp'].forEach(f => {
      const inp = card.querySelector('input[data-field="'+f+'"][data-idx="'+i+'"]');
      if (inp && inp !== act && String(p[f] ?? '') !== inp.value) inp.value = p[f] ?? '';
    });
    // NOTE: do not write textContent on `big`. It is a CONTAINER holding the
    // current-HP input, a "/" separator and the max-HP input — setting text on
    // it replaced all three with a bare number, so a single damage click wiped
    // the editable HP fields off the card until the next full _render().
    // Left over from when that element really did hold plain text. The loop
    // above already puts the new value in the input, which is the whole job.
    return true;
  },

  _wire(){
    const b=this._body;if(!b)return;
    // Drag a party card → drop on Combat Tracker to add to combat. Suppress
    // drag when grabbing inputs/buttons so text selection still works.
    b.querySelectorAll('.char-card').forEach(card=>{
      card.addEventListener('dragstart', e=>{
        if (e.target.closest('input,select,textarea,button,.icon-picker,.pip,.party-hp-dmg,.slot-pip,.party-hp-type,.char-resize-grip')){ e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('application/x-skt-party-pi', card.dataset.cidx);
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', ()=>card.classList.remove('dragging'));
      // Right-click anywhere on the card — or a long-press on a touchscreen —
      // opens its ⋯ menu where the pointer is. It opened the workspace's own
      // menu (the list of windows). Fields keep the browser's menu (copy,
      // paste), and the inspiration pill keeps its reasons menu below.
      const openCardMenu = (x, y, ev) => {
        if (ev && ev.target && ev.target.closest && ev.target.closest('input, textarea, select, [data-act="insp"]')) return;
        const btn = card.querySelector('[data-act="actions-menu"]'); if (!btn) return;
        btn._menuAt = { left: x, top: y, right: x, bottom: y - 4 };
        try { btn.click(); } finally { btn._menuAt = null; }
      };
      card.addEventListener('contextmenu', e => {
        if (e.target.closest('input, textarea, select')) return;
        e.preventDefault(); e.stopPropagation();
        openCardMenu(e.clientX, e.clientY);
      });
      if (typeof addLongPress === 'function') addLongPress(card, openCardMenu);
      // Right-click (or long-press on mobile) the Heroic Inspiration row to award via a pre-set reason.
      const inspRow = card.querySelector('[data-act="insp"]');
      const openInspMenu = (x, y) => {
        const idx = +card.dataset.cidx;
        const reasons = state.settings?.inspirationReasons || [];
        // (the reason went nowhere: it granted Inspiration exactly as Grant
        // does. Now it's in the game log, for the table to see why.)
        const items = reasons.map(r => ({
          label: r,
          onClick: () => {
            state.party[idx] = {...state.party[idx], inspiration: true};
            save();
            this._render();
            sktInspLog(state.party[idx], r);
          },
        }));
        items.push({ label: '✏ Edit reasons…', onClick: () => this._manageInspirationReasons() });
        showContextMenu(x, y, items);
      };
      inspRow?.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation();
        openInspMenu(e.clientX, e.clientY);
      });
      if (inspRow) addLongPress(inspRow, openInspMenu);
      // Drag-reorder: dropping a party card onto another party card
      // moves it to that position. The same drag still works for cross-panel
      // drops (combat tracker, battle map) — those panels listen on their own
      // bodies, so a drop on a .char-card never reaches them.
      card.addEventListener('dragover', e => {
        if (!e.dataTransfer.types.includes('application/x-skt-party-pi')) return;
        e.preventDefault();
        const r = card.getBoundingClientRect();
        const before = (e.clientY - r.top) < r.height / 2;
        card.classList.toggle('drop-before', before);
        card.classList.toggle('drop-after', !before);
      });
      card.addEventListener('dragleave', () => card.classList.remove('drop-before','drop-after'));
      card.addEventListener('drop', e => {
        card.classList.remove('drop-before','drop-after');
        const fromStr = e.dataTransfer.getData('application/x-skt-party-pi');
        if (!fromStr) return;
        const from = parseInt(fromStr);
        const to0 = parseInt(card.dataset.cidx);
        const r = card.getBoundingClientRect();
        const before = (e.clientY - r.top) < r.height / 2;
        let to = to0 + (before ? 0 : 1);
        // Ignore no-op drops (onto self or on the immediate boundary)
        if (from === to0 || from === to0 + (before ? -1 : 0)) return;
        if (from < to) to -= 1; // splice-from-earlier-index correction
        e.preventDefault(); e.stopPropagation();
        const [moved] = state.party.splice(from, 1);
        state.party.splice(to, 0, moved);
        save(); this._render();
      });
    });
    // Inputs
    // Keep the .char-hp-temp[value="0"] dim selector honest while the user
    // types. That selector matches the value ATTRIBUTE (the rendered default),
    // not the live IDL value — so without this, editing a 0 to a real number
    // (or vice versa) wouldn't update the dim state until a full re-render.
    // Mirror each keystroke onto the attribute so the rule re-evaluates live.
    b.querySelectorAll('.char-hp-temp').forEach(inp=>{
      inp.addEventListener('input',()=>inp.setAttribute('value', inp.value));
    });
    b.querySelectorAll('input[data-field]').forEach(inp=>{
      inp.addEventListener('change',e=>{
        const i=+e.target.dataset.idx, f=e.target.dataset.field;
        let v=e.target.value;
        if(['hp','hpMax','ac','init','spd','tempHp','gold'].includes(f))v=parseInt(v)||0;
        if (f === 'gold' && v < 0) v = 0;
        // Temp HP can never go negative — taking damage just zeroes it out
        // before any further damage hits real HP, but the field itself
        // shouldn't display a negative buffer.
        if (f === 'tempHp' && v < 0) v = 0;
        const was = state.party[i];
        state.party[i]={...state.party[i],[f]:v};
        // A built character's AC, initiative and speed are worked out from its
        // build: a number typed here that only reached the sheet was undone by
        // the next recompute (16 typed as 19 came back as 16). It's the
        // build's custom bonus now, as the sheet's Customize keeps one.
        if (['ac', 'init', 'spd'].includes(f)) state.party[i] = sktTypedStat(state.party[i], was, f, v);
        // Typing a max at or above the normal one (a level-up mid-drain, or a
        // fix) means the maximum IS that now — the reduction is over.
        if (f === 'hpMax' && typeof state.party[i].hpMaxNormal === 'number' && v >= state.party[i].hpMaxNormal){
          const p2 = {...state.party[i]}; delete p2.hpMaxNormal; delete p2.hpMaxNote; state.party[i] = p2;
        }
        // A built character's maximum lives in its build; a number typed here
        // that only reached the sheet was undone by the next recompute. It's
        // the maximum entered by hand now (levelling up adds to it).
        if (f === 'hpMax' && v > 0 && state.party[i].build && typeof state.party[i].hpMaxNormal !== 'number'){
          const b2 = {...state.party[i].build, hp: {...(state.party[i].build.hp || { rolls: {} }), method: 'manual', manual: Math.max(1, v - sktBuffSum(state.party[i].id).hp)}};
          state.party[i] = {...state.party[i], build: b2};
        }
        // Mirror to the combat slot BEFORE saving so localStorage (and the
        // resulting Firebase push) captures both halves in one write. If the
        // sync happened after save(), the persisted value would be stale and
        // a later save anywhere could push the old combatants back out.
        if(['hp','hpMax','ac','name'].includes(f))syncPartyToCombat(i);
        save();
        // HP / hpMax / tempHp partial update. When the card's VISUAL STATE
        // changes (alive↔downed, tempHp 0↔>0), the surgical bar/numeral
        // recolor isn't enough — we also need to toggle the .downed class
        // on the card, add/remove the downed banner, and add/remove the
        // .hp-bar-temp marker. Those are markup-structure changes, so we
        // fall back to a full _render(). Within-range edits (HP stays >0,
        // tempHp stays 0 or stays >0) keep the fast inline update.
        if(f==='hp'||f==='hpMax'||f==='tempHp'){
          if (!this._patchHp(i)) this._render();
        }
      });
      inp.addEventListener('click',e=>e.stopPropagation());
    });

    // Resize grips on each card — dragging any grip changes the minimum
    // card width for the WHOLE grid (so all cards stay the same size). The
    // setting persists in state.settings.partyCardWidth and syncs across
    // tabs via the normal save() path.
    b.querySelectorAll('.char-resize-grip').forEach(grip => {
      // Pointer events: a mouse, a finger or a pen (it took a mouse only, so on
      // a touchscreen the cards couldn't be resized).
      grip.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        const card = grip.closest('.char-card');
        if (!card) return;
        const startX = e.clientX;
        const startW = card.getBoundingClientRect().width;
        const onMove = (mv) => {
          // Width grows when dragged right (positive dx). Clamp matches the
          // render-time clamp so saved + live values agree. Wider range
          // (140-640 px) so "any size" actually feels like any size.
          const next = Math.max(140, Math.min(640, Math.round(startW + (mv.clientX - startX))));
          b.style.setProperty('--party-card-w', next + 'px');
          this._pendingCardWidth = next;
        };
        const onUp = () => {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onUp);
          if (this._pendingCardWidth != null){
            if (!state.settings) state.settings = {};
            state.settings.partyCardWidth = this._pendingCardWidth;
            this._pendingCardWidth = null;
            save();
          }
        };
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onUp);
      });
      // Also suppress click + dragstart so the card itself doesn't try to
      // drag-to-combat when the grip is grabbed.
      grip.addEventListener('click', e => e.stopPropagation());
      grip.addEventListener('dragstart', e => { e.preventDefault(); e.stopPropagation(); });
    });

    // Heal/damage amount input — suppress drag/card-click and persist the
    // typed value across renders so the DM doesn't have to re-type.
    b.querySelectorAll('.party-hp-amt').forEach(inp => {
      inp.addEventListener('click', e => e.stopPropagation());
      inp.addEventListener('mousedown', e => e.stopPropagation());
      inp.addEventListener('change', () => {
        const v = parseInt(inp.value) || 0;
        const cid = state.party[+inp.dataset.idx]?.id;
        if (v > 0 && cid) this._lastDmgAmount[cid] = v;
      });
    });

    // A big pool's number, typed: kept between 0 and the most, undoable as a step is.
    b.querySelectorAll('.pip-count-n').forEach(inp => {
      inp.addEventListener('click', e => e.stopPropagation());
      inp.addEventListener('mousedown', e => e.stopPropagation());
      inp.addEventListener('change', () => {
        const i = +inp.dataset.idx, ri = +inp.dataset.ri, v = parseInt(inp.value, 10), p = state.party[i];
        if (!p || !(p.resources || [])[ri] || !(v >= 0)){ this._render(); return; }
        const set = () => { const res = [...state.party[i].resources]; res[ri] = { ...res[ri], current: Math.min(res[ri].max || 0, v) }; state.party[i] = { ...state.party[i], resources: res }; save(); this._render(); };
        if (typeof sktUndoable === 'function') sktUndoable((p.name || '') + ' — a resource', set, { quiet: true }); else set();
      });
    });

    // Damage-type select — same suppress + persist-last-choice dance, plus
    // updating the overlay abbreviation label. Map kept here so both render
    // path and change path agree on the 2-letter codes.
    const ABBR = {'':'—','acid':'ac','bludgeoning':'bl','cold':'co','fire':'fi','force':'fo','lightning':'li','necrotic':'ne','piercing':'pi','poison':'po','psychic':'ps','radiant':'ra','slashing':'sl','thunder':'th'};
    b.querySelectorAll('.party-hp-type').forEach(sel => {
      sel.addEventListener('click', e => e.stopPropagation());
      sel.addEventListener('mousedown', e => e.stopPropagation());
      sel.addEventListener('change', () => {
        const cid = state.party[+sel.dataset.idx]?.id;
        if (cid) this._lastDmgType[cid] = sel.value;
        const lbl = sel.parentElement?.querySelector('.party-hp-type-label');
        if (lbl) lbl.textContent = ABBR[sel.value] || '—';
        const wrap = sel.parentElement;
        if (wrap) wrap.title = 'Damage type — applies this PC\'s resist/vuln/immune (set them in the Stats tab; current: ' + (sel.value || 'untyped') + ')';
      });
    });

    // (Inventory tab removed — no inv-edit wiring needed.)

    // [data-act] clicks are dispatched by the delegated body listener
    // attached in mount() — see _onAction below.
  },

  // Single dispatch for every [data-act] click inside the panel body.
  // `el` is the closest [data-act] element to the click target.
  // What the card changes with one click goes on the undo stack (Ctrl+Z, the
  // command palette). Only damage, healing and the rests did; a misclick on a
  // raging barbarian's pill ended the rage, and starting it again cost
  // another use. Ending a rage or a form says so with an Undo button; the
  // rest are quiet — a pip clicks back as easily as it clicked.
  _UNDO_ACTS: { 'rage-on': 'rage', 'rage-off': 'rage ended', 'ws-end': 'Wild Shape ended', 'pip': 'a resource', 'pip-step': 'a resource',
                'slot': 'a spell slot', 'insp': 'Inspiration', 'bardic-insp': 'Bardic Inspiration used', 'cond-remove': 'a condition', 'conc-drop': 'concentration dropped' },
  _onAction(el, e){
      const act=el.dataset.act, i=+el.dataset.idx;
      if (this._UNDO_ACTS[act] && !this._inUndo && typeof sktUndoable === 'function'){
        const who = (state.party[i] || {}).name || '';
        this._inUndo = true;
        try { return sktUndoable(who + ' — ' + this._UNDO_ACTS[act], () => this._onAction(el, e), { quiet: act !== 'rage-off' && act !== 'ws-end' }); }
        finally { this._inUndo = false; }
      }
      if(act==='party-add'){ this._addCharacter(); return; }
      if(act==='party-compact'){ if (!state.settings) state.settings = {}; state.settings.partyCompact = !state.settings.partyCompact; save(); this._render(); return; }
      if(act==='party-rest'){ this._openRestMenu(el); return; }
      if(act==='party-ask'){ if (typeof sktOpenAskRoll === 'function') sktOpenAskRoll((state.combatants || []).some(c => c.isPC) ? { kind: 'init' } : {}); return; }
      if(act==='insp'){const giving=!state.party[i].inspiration;state.party[i]={...state.party[i],inspiration:giving};save();this._render();if(giving)sktInspLog(state.party[i]);}
      // The recipient uses their die: clear it.
      else if(act==='bardic-insp'){
        if (state.party[i].bardicInspiration){ state.party[i]={...state.party[i],bardicInspiration:false,bardicFrom:null}; save(); this._render(); }
        else if (typeof sktAskBardic === 'function') sktAskBardic({ to: state.party[i].id });
      }
      // Give one: a use comes off the bard's pool.
      else if(act==='bardic-give'){ if (typeof sktAskBardic === 'function') sktAskBardic({ to: state.party[i].id }); }
      // Concentration set/drop — set prompts for the spell name; drop clears.
      else if(act==='conc-set'){
        const cur = state.party[i].concentration || '';
        showModal('Concentration spell', [
          { id:'spell', label:'Spell name', type:'text', value:cur, placeholder:'Bless · Hex · Haste · Spiritual Weapon …' },
        ], 'Save').then(r => {
          if (!r) return;
          const name = (r.spell||'').trim();
          state.party[i] = {...state.party[i], concentration: name || null};
          save(); this._render();
        });
      }
      else if(act==='conc-drop'){
        state.party[i] = {...state.party[i], concentration: null};
        save(); this._render();
      }
      // Exhaustion stepper — clamped 0–6 per 2024 rules.
      else if(act==='exh-up'){
        const cur = +state.party[i].exhaustion || 0;
        state.party[i] = {...state.party[i], exhaustion: Math.min(6, cur + 1)};
        save(); this._render();
      }
      else if(act==='exh-down'){
        const cur = +state.party[i].exhaustion || 0;
        state.party[i] = {...state.party[i], exhaustion: Math.max(0, cur - 1)};
        save(); this._render();
      }
      // ⋯ actions menu — rare or "drill-down" actions consolidated in one
      // place so the always-visible card stays clean. Class-conditional
      // entries (rage, wild shape) only appear when applicable.
      //
      // All handlers re-resolve the party slot by ID inside their onClick
      // (via the resolve() helper). The menu survives _render(), so if a
      // remote peer or local drag-reorder shuffles state.party between
      // open + click, the captured index `i` would point at the wrong PC
      // (or none). Looking up by id at click time keeps the menu correct.
      else if(act==='hpmax-restore'){ this._restoreMaxHp(i); }
      else if(act==='score-restore'){ const k = el.dataset.ab, p0 = state.party[i]; sktUndoable(p0.name + '’s ' + SKT_SCORE_NAME[k] + ' is back', () => { panelDefs.combat._restoreScore(Object.assign({ isPC: true }, { id: p0.id }), k); save(); this._render(); }); }
      else if(act==='actions-menu'){
        const c = state.party[i]; if (!c) return;
        const cid = c.id;
        // Re-resolve the party slot at click time. Returns { idx, c } or
        // null if the PC has been removed since the menu opened.
        const resolve = () => {
          const idx = state.party.findIndex(p => p.id === cid);
          return idx < 0 ? null : { idx, c: state.party[idx] };
        };
        // (a right-click on the card opens it where the pointer is: _menuAt)
        const rect = el._menuAt || el.getBoundingClientRect();
        const items = [];
        const cls = String(c.cls || c.sheet?.class || '').toLowerCase();
        const isBarb  = /\bbarbarian\b/.test(cls);
        const isDruid = /\bdruid\b/.test(cls);
        if (typeof openCharSheet === 'function') items.push({ label: '📜 Character sheet', onClick: () => { const r = resolve(); if (r) openCharSheet(state.party[r.idx].id); } });
        if (typeof sktExportCharacter === 'function') items.push({ label: '⤓ Export to a file', onClick: () => { const r = resolve(); if (r) sktExportCharacter(state.party[r.idx]); } });
        // Built in the character builder: level up, or change a choice.
        if (c.build && typeof openCharBuilder === 'function'){
          if ((c.build.level || 1) < 20)
            items.push({ label: '⬆ Level up to ' + ((c.build.level || 1) + 1), onClick: () => { const r = resolve(); if (r) openCharBuilder({ idx: r.idx, levelup: true }); } });
          items.push({ label: '✎ Edit in the character builder', onClick: () => { const r = resolve(); if (r) openCharBuilder({ idx: r.idx }); } });
        }
        // Imported from a PDF: rebuild it in the builder, its choices filled in from the sheet.
        else if (!c.foe && typeof openCharBuilder === 'function')
          items.push({ label: '⇪ Rebuild in the character builder', onClick: () => { const r = resolve(); if (r) openCharBuilder({ idx: r.idx }); } });
        // A line to this player's phone and nobody else's.
        if (typeof sktWhisperTo === 'function' && !c.foe){
          items.push({ label: '\ud83d\udcac Whisper to ' + c.name + '\u2026',
                       onClick: () => { const r = resolve(); if (r) sktWhisperTo(r.c.id); } });
        }
        // Quick d20 roll — pops a sub-menu of initiative/saves/skill/death save.
        items.push({
          label: '🎲 Roll d20…',
          onClick: () => {
            const r0 = resolve(); if (!r0) return;
            const liveC = r0.c;
            const rollItems = [];
            // What can be rolled from here: initiative and the six saves, at
            // the numbers the sheet uses.
            const ab = liveC.abilities || {};
            const sh = liveC.sheet || {};
            const sg = v => (v >= 0 ? '+' : '') + v;
            const rolls = [];
            const ini = typeof liveC.init === 'number' ? liveC.init : typeof ab.dex === 'number' ? Math.floor((ab.dex - 10) / 2) : 0;
            rolls.push({ key: 'init', label: 'Initiative', mod: ini, kind: 'init' });
            const saves = sh.saves || {};
            [['str','STR'],['dex','DEX'],['con','CON'],['int','INT'],['wis','WIS'],['cha','CHA']].forEach(([k, lbl]) => {
              let v = saves[k];
              if (v == null && typeof ab[k] === 'number') v = Math.floor((ab[k]-10)/2);
              if (v == null) return;
              rolls.push({ key: k, label: lbl + ' save', mod: +v || 0, kind: 'save:' + k });
            });
            rollItems.push({ label: '⚡ Initiative (' + sg(ini) + ')', onClick: () => this._cardRoll(cid, rolls[0]) });
            if (rolls.length > 1){
              rollItems.push({ label: '─────', disabled: true });
              rolls.slice(1).forEach(x => rollItems.push({ label: x.label + ' (' + sg(x.mod) + ')', onClick: () => this._cardRoll(cid, x) }));
            }
            if ((liveC.hp || 0) <= 0){
              rollItems.push({ label: '─────', disabled: true });
              rollItems.push({ label:'💀 Death save', onClick: () => {
                const r = sktRollDeathSave(liveC);
                save(); this._render(); panelDefs.combat?._render?.();
                showToast(liveC.name + ' · death save ' + r.msg);
              }});
            }
            // Advantage the DM gives, or the die a player rolled at the table.
            rollItems.push({ label: '─────', disabled: true });
            rollItems.push({ label: '🎲 With advantage, or a die from the table…', onClick: () => {
              showModal('Roll for ' + liveC.name, [
                { id: 'what', label: 'Roll', type: 'select', value: 'init', options: rolls.map(x => ({ value: x.key, label: x.label + ' (' + sg(x.mod) + ')' })) },
                { id: 'mode', label: 'Advantage', type: 'select', value: 'normal', options: [{ value: 'normal', label: 'Normal' }, { value: 'adv', label: 'Advantage' }, { value: 'dis', label: 'Disadvantage' }] },
                { id: 'die', label: 'The d20 rolled at the table (blank: roll it here)', type: 'number', value: '', min: 1, max: 20 },
              ], 'Roll').then(v => {
                if (!v) return;
                const x = rolls.find(y => y.key === v.what) || rolls[0];
                const d = parseInt(v.die, 10);
                this._cardRoll(cid, x, v.mode, d >= 1 && d <= 20 ? d : null);
              });
            }});
            showContextMenu(rect.left, rect.bottom + 4, rollItems);
          }
        });
        // Away from the party (the Donjon's prison, a player missing the
        // session): out of the party's rests, roll requests and fights.
        items.push({
          label: c.away ? '↩ Back with the party' : '⏸ Away from the party',
          onClick: () => {
            const r = resolve(); if (!r) return;
            const away = !r.c.away;
            sktUndoable(r.c.name + (away ? ' away from the party' : ' back with the party'), () => {
              if (away) r.c.away = true; else delete r.c.away;
              save(); this._render(); panelDefs.combat?._render?.(); panelDefs.turnview?._render?.();
            }, { keys: ['skt-party-v1'] });
          }
        });
        items.push({ label: '─────', disabled: true });
        // Combat toggle
        const inCombatNow = !!(state.combatants && state.combatants.find(co => co.id === cid));
        items.push({
          label: inCombatNow ? '⚔ Remove from combat' : '⚔ Add to combat',
          onClick: () => {
            const r = resolve(); if (!r) return;
            const cIdx = state.combatants.findIndex(co => co.id === cid);
            if (cIdx >= 0){
              // Combat owns the turn order — see combat.js _removeCombatantAt.
              // Splicing here and resetting the active id to combatants[0]
              // rewound the initiative order to the top mid-round.
              sktUndoable(r.c.name + ' out of the fight', () => { panelDefs.combat._removeCombatantAt(cIdx); save(); this._render(); panelDefs.combat?._render?.(); }, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
            } else if (panelDefs.combat?._addPartyToCombat){
              panelDefs.combat._addPartyToCombat(r.idx);
              this._render();
            }
          }
        });
        // Rage (barb)
        if (isBarb){
          items.push({
            label: c.rage ? '💢 End rage' : '💢 Enter rage',
            onClick: () => {
              const r = resolve(); if (!r) return;
              this._setRage(r.idx, !r.c.rage);
            }
          });
        }
        // Concentrating on Polymorph (cast between fights, say): who, into what.
        if (c.concentration === 'Polymorph' && panelDefs.combat && typeof panelDefs.combat.openPolymorph === 'function') items.push({
          label: '🐾 Polymorph: who, into what…', onClick: () => { const r = resolve(); if (r) panelDefs.combat.openPolymorph({ by: r.c.id }); } });
        // Wild Shape (druid)
        if (isDruid && !(c.wildshape && c.wildshape.poly)){
          items.push({
            label: c.wildshape ? '🐺 Revert wild shape' : '🐺 Wild shape…',
            onClick: () => {
              const r = resolve(); if (!r) return;
              r.c.wildshape ? this._endWildShape(r.idx) : this._editWildShape(r.idx);
            },
          });
        }
        // Conditions and exhaustion, from the card itself.
        items.push({
          label: '⚠ Conditions…',
          onClick: () => { const r = resolve(); if (r) setTimeout(() => this._openCondMenu(r.idx, rect.left, rect.bottom + 4), 0); },
        });
        // Concentration, set from the card. The card could only drop it (the
        // badge); setting it took the combat tracker or a cast from the sheet,
        // so a spell cast at the table between fights had nowhere to go.
        items.push({
          label: c.concentration ? '🌀 Concentrating on ' + c.concentration + '…' : '🌀 Concentrating on…',
          onClick: () => { const r = resolve(); if (r) this._onAction({ dataset: { act: 'conc-set', idx: String(r.idx) } }); },
        });
        items.push({
          label: '😩 Exhaustion' + ((+c.exhaustion || 0) ? ' (level ' + (+c.exhaustion) + ')' : '') + '…',
          onClick: () => {
            const r = resolve(); if (!r) return;
            showModal('Exhaustion — ' + r.c.name, [{ id: 'lvl', label: 'Level (0 to 6; 6 is death)', type: 'number', value: +r.c.exhaustion || 0, min: 0 }], 'Set').then(v => {
              if (!v) return; const q = resolve(); if (!q) return;
              state.party[q.idx] = { ...q.c, exhaustion: Math.max(0, Math.min(6, parseInt(v.lvl, 10) || 0)) };
              if (sktExhaustionDeath(state.party[q.idx])){ syncPartyToCombat(q.idx); showToast('💀 ' + q.c.name + ' — exhaustion 6: dies', { alert: true }); }
              save(); this._render(); panelDefs.combat?._render?.();
            });
          },
        });
        // Lowered maximum HP (Life Drain, Harm…), until a long rest.
        items.push({
          label: '🩸 Reduce max HP…',
          onClick: () => { const r = resolve(); if (r) this._promptReduceMaxHp(r.idx); },
        });
        if (typeof sktMaxHpLoss === 'function' && sktMaxHpLoss(c)){
          items.push({
            label: '↺ Restore max HP (normally ' + c.hpMaxNormal + ')',
            onClick: () => { const r = resolve(); if (r) this._restoreMaxHp(r.idx); },
          });
        }
        // Hit die spend
        if (c.hitDice && c.hitDice.max){
          items.push({
            label: `🎲 Spend a hit die (${c.hitDice.current||0}/${c.hitDice.max})`,
            disabled: (c.hitDice.current||0) === 0,
            onClick: () => {
              const r = resolve(); if (!r) return;
              this._spendHitDie(r.idx);
            },
          });
        }
        // Inspiration: the card's own Grant / 🎵 Bardic buttons and badges do
        // this, so the menu repeats it only on a compact card, which hides
        // them. Bardic goes through the bard's pool like the button does —
        // this entry used to hand one out without spending a use.
        if (state.settings && state.settings.partyCompact){
          items.push({ label: '─────', disabled: true });
          items.push({
            label: c.inspiration ? '✨ Spend Heroic Inspiration' : '✨ Grant Heroic Inspiration',
            onClick: () => {
              const r = resolve(); if (!r) return;
              const giving = !r.c.inspiration;
              state.party[r.idx] = {...r.c, inspiration: giving};
              save(); this._render();
              if (giving) sktInspLog(state.party[r.idx]);
            }
          });
          const bardsHere = (typeof sktBards === 'function') ? sktBards().filter(b => b.id !== c.id) : [];
          if (c.bardicInspiration || bardsHere.length) items.push({
            label: c.bardicInspiration ? '🎵 Use Bardic Inspiration' : '🎵 Give Bardic Inspiration…',
            onClick: () => {
              const r = resolve(); if (!r) return;
              if (r.c.bardicInspiration){ state.party[r.idx] = {...r.c, bardicInspiration: false, bardicFrom: null}; save(); this._render(); }
              else if (typeof sktAskBardic === 'function') sktAskBardic({ to: r.c.id });
            }
          });
        }
        items.push({ label: '─────', disabled: true });
        items.push({ label:'✎ Edit details…',  onClick: () => {
          const r = resolve(); if (!r) return;
          this._openCharDetailsEditor(r.idx);
        }});
        items.push({ label:'📋 Manage Party…', onClick: () => this._openManageParty() });
        items.push({ label:'🗑 Remove from party', onClick: () => {
          const r0 = resolve(); if (!r0) return;
          const liveC = r0.c;
          showModal('Remove '+liveC.name+'?',[],'Remove').then(ans => {
            if(ans === null) return;
            // Re-resolve AGAIN inside the modal callback — the modal is
            // async and the array may have shifted between menu open and
            // confirm click.
            const r2 = resolve(); if (!r2) return;
            state.party.splice(r2.idx, 1); save(); this._render();
          });
        }});
        showContextMenu(rect.left, rect.bottom + 4, items);
      }
      // Roll history disclosure — flips _historyOpen[cid].
      else if(act==='roll-history-toggle'){
        const cid = el.dataset.cid;
        if (!this._historyOpen) this._historyOpen = {};
        this._historyOpen[cid] = !this._historyOpen[cid];
        this._render();
      }
      else if(act==='hd-spend'){
        const idx = +el.dataset.idx, n = +el.dataset.n;
        const c = state.party[idx]; if (!c || !c.hitDice) return;
        const die = el.dataset.die || null;
        const pool = sktHdPools(c).find(p => !die || p.die === die);
        if (!pool || n > pool.current) return; // empty pip — ignore
        this._spendHitDie(idx, die || pool.die);
      }
      // Heal/damage strip — same shape as the combat tracker's. Reads the
      // amount from this card's own input, drains tempHp first, and mirrors
      // the change into any active combat slot via _applyHpDelta.
      else if(act==='hp-heal' || act==='hp-damage'){
        const card = el.closest('.char-card');
        const amtInp = card?.querySelector('.party-hp-amt');
        const typeSel = card?.querySelector('.party-hp-type');
        const amt = Math.max(0, parseInt(amtInp?.value) || 0);
        if (!amt) return;
        const cid = state.party[i]?.id;
        if (cid) this._lastDmgAmount[cid] = amt;
        const type = typeSel ? typeSel.value : '';
        const who = state.party[i]?.name || 'Character';
        const label = act === 'hp-damage' ? `${who} took ${amt} damage` : `${who} healed ${amt}`;
        sktUndoable(label, () => {
          if (act === 'hp-damage') this._applyHpDelta(i, -amt, type);
          else                     this._applyHpDelta(i, +amt);
        });
      }
      // (long-rest / short-rest live in the window-options menu now, not a
      // top-of-panel toolbar; their handlers are reachable via menuItems().)
      // Rage toggle — flips c.rage. Damage handler honors the B/P/S resist
      // on damage with one of those types when c.rage is true. No data
      // mutation beyond the flag — players & DMs still narrate the rest.
      else if(act==='rage-on')  this._setRage(i, true);
      else if(act==='rage-off') this._setRage(i, false);
      else if(act==='ws-start') this._editWildShape(i);
      else if(act==='ws-edit')  this._editWildShape(i);
      else if(act==='ws-end')   this._endWildShape(i);
      // (expand-all / collapse-all removed; per-card toggle on each sheet
      // remains the only path to open/close a sheet.)
      // Resist/Immune/Vuln editor — toggle visible state per-PC; cycle a type
      // through the four states (none → resist → immune → vulnerable → none).
      else if(act==='resist-toggle'){
        const cid = el.dataset.cid;
        if (!this._resistancesOpen) this._resistancesOpen = {};
        this._resistancesOpen[cid] = !this._resistancesOpen[cid];
        this._render();
      }
      else if(act==='resist-cycle'){
        const idx = +el.dataset.idx, type = el.dataset.type, next = el.dataset.next;
        const c = state.party[idx]; if (!c) return;
        const drop = (key) => { c[key] = (c[key]||[]).filter(t => String(t).toLowerCase() !== type); };
        drop('resistances'); drop('immunities'); drop('vulnerabilities');
        const map = { resist:'resistances', immune:'immunities', vulnerable:'vulnerabilities' };
        if (map[next]){
          c[map[next]] = [...(c[map[next]]||[]), type];
        }
        save(); this._render();
      }
      // One-click add-or-remove this PC from combat. Calls into combat.js
      // for the add path so name-numbering, init-mod, portrait, etc. all use
      // the same code as drag-drop. Remove uses splice + _render.
      else if(act==='toggle-combat'){
        const c = state.party[i]; if (!c) return;
        const cIdx = state.combatants.findIndex(co => co.id === c.id);
        if (cIdx >= 0){
          // The comment here used to promise it advanced to the next
          // combatant; the code jumped to combatants[0]. Combat owns this —
          // see combat.js _removeCombatantAt.
          sktUndoable(c.name + ' out of the fight', () => { panelDefs.combat._removeCombatantAt(cIdx); save(); this._render(); panelDefs.combat?._render?.(); }, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
        } else {
          // Reuse combat.js's _addPartyToCombat so init-mod / portrait / etc.
          // get computed the same way as a drag-drop. Falls back to a minimal
          // push when the combat panel isn't loaded.
          if (panelDefs.combat && typeof panelDefs.combat._addPartyToCombat === 'function'){
            panelDefs.combat._addPartyToCombat(i);
          } else {
            const dexMod = (c.abilities && typeof c.abilities.dex==='number') ? Math.floor((c.abilities.dex-10)/2) : 0;
            state.combatants.push({id:c.id, name:c.name, isPC:true, cls:c.cls||'fighter', hp:c.hp, hpMax:c.hpMax, ac:c.ac, initBonus: c.init || dexMod, initiative: c.init || 0, conditions:(c.conditions || []).slice()});
            c.conditions = [];
            if (!state.combatRound) state.combatRound = 1;
            save();
          }
          this._render();
          showToast(c.name + ' added to combat');
        }
      }
      // Condition chip × removes from BOTH combat slot and party-side list
      // (a chip can come from either). Belt and suspenders.
      else if(act==='cond-remove'){
        const cond = el.dataset.cond;
        const c = state.party[i]; if (!c) return;
        if (Array.isArray(c.conditions)){
          c.conditions = c.conditions.filter(x => x !== cond);
        }
        const co = state.combatants.find(x => x.id === c.id);
        if (co && Array.isArray(co.conditions)){
          co.conditions = co.conditions.filter(x => x !== cond);
        }
        save(); this._render(); panelDefs.combat?._render?.();
      }
      // "+ Cond" pill — open the same condition list the combat tracker uses.
      // SEARCH_DATA is the data-loader's flat catalog with cat:'condition'.
      else if(act==='passives'){
        const c = state.party[i]; if (!c || typeof sktPassive !== 'function') return;
        const rect = el.getBoundingClientRect();
        showContextMenu(rect.left, rect.bottom + 4, this._passiveLines(c).map(t => ({ label: t, onClick: () => {} })));
      }
      else if(act==='cond-add'){
        const rect = el.getBoundingClientRect();
        this._openCondMenu(i, rect.left, rect.bottom + 4);
      }
      // (Inventory tab removed.)
      else if(act==='xp-levelup'){
        if (typeof openCharBuilder === 'function') openCharBuilder({ idx: +el.dataset.idx, levelup: true });
      }
      else if(act==='open-log'){
        openPanel('gamelog');
      }
      else if(act==='open-extras'){
        const c = state.party[+el.dataset.idx]; if (c && typeof openCharSheet === 'function') openCharSheet(c.id, { tab: 'extras' });
      }
      else if(act==='open-sheet'){
        const c = state.party[+el.dataset.idx]; if (c && typeof openCharSheet === 'function') openCharSheet(c.id);
      }
      else if(act==='death-roll'){
        const c = state.party[+el.dataset.idx]; if (!c) return;
        // Rolled at the table, or here.
        showConfirm(c.name + ' makes a death save: 10 or more is a success, a 1 counts twice, a 20 brings them back at 1 HP. Rolled it at the table? Type the d20; leave it empty to roll here.',
          { title: 'Death save', confirmLabel: 'Death save', input: { label: 'The d20 rolled', min: 1, max: 20 } }).then(ok => {
          if (!ok) return;
          const r = this._undoQuiet(c.name + ' death save', () => { const x = sktRollDeathSave(c, typeof ok === 'number' ? ok : null); save(); return x; });
          this._render(); panelDefs.combat?._render?.();
          showToast(c.name + ' · death save ' + r.msg);
        });
      }
      else if(act==='hd-rest'){
        const idx = +el.dataset.idx;
        const c = state.party[idx]; if (!c) return;
        // The same rules the party-wide rest uses. This used to be its own
        // half-implementation: all hit dice back instead of half, and nothing
        // else restored at all.
        sktUndoable(c.name + ' took a long rest', () => {
          this._longRestOne(c, idx);
          save(); this._render();
          panelDefs.combat?._render?.();
        });
      }
      else if(act==='icon-btn'){
        this._pickerOpen=this._pickerOpen===i?null:i;
        this._render();
      }
      else if(act==='set-icon'){
        state.party[i]={...state.party[i],icon:el.dataset.icon};
        this._pickerOpen=null;save();this._render();
        panelDefs.combat?._render?.();
      }
      else if(act==='upload-icon'){
        // Trigger a hidden file input — keep picker open until upload finishes
        const inp=document.createElement('input');
        inp.type='file'; inp.accept='image/*';
        inp.addEventListener('change',async ev=>{
          const f=ev.target.files[0]; if(!f) return;
          try {
            const dataUrl = await showCropModal(f, {size:96, shape:'circle', title:'Crop character icon'});
            if (!dataUrl) return; // user cancelled
            state.party[i]={...state.party[i],icon:dataUrl};
            this._pickerOpen=null; save(); this._render();
            panelDefs.combat?._render?.();
          } catch(err){ showToast('Upload failed: '+err.message); }
        });
        inp.click();
      }
      else if(act==='pip'){
        const ri=+el.dataset.ri, pi=+el.dataset.pi;
        const res=[...state.party[i].resources];
        const r={...res[ri]};
        // One a click: a filled pip spends one, an empty one gives one back.
        // (It emptied everything from the pip clicked — the first of five, all five.)
        r.current=Math.max(0,Math.min(r.max||0,(r.current||0)+(pi<(r.current||0)?-1:1)));
        res[ri]=r;
        state.party[i]={...state.party[i],resources:res};
        save();this._render();
      }
      else if(act==='slot'){
        // As the pips above: a lit one spends one, a dark one gives one back.
        const l = +el.dataset.lvl, pi = +el.dataset.pi;
        const p0 = state.party[i]; if (!p0 || !p0.sheet || !p0.sheet.spellSlots || !p0.sheet.spellSlots[l]) return;
        const s = { ...p0.sheet.spellSlots[l] }, t = +s.total || 0, left = t - (+s.expended || 0);
        s.expended = Math.max(0, Math.min(t, t - (left + (pi < left ? -1 : 1))));
        state.party[i] = { ...p0, sheet: { ...p0.sheet, spellSlots: { ...p0.sheet.spellSlots, [l]: s } } };
        save(); this._render();
      }
      else if(act==='pip-step'){
        // Compact-mode +/- button on large pools. Clamps to [0, max].
        const ri=+el.dataset.ri, dir=parseInt(el.dataset.dir,10)||0;
        const res=[...state.party[i].resources];
        const r={...res[ri]};
        r.current = Math.max(0, Math.min(r.max||0, (r.current||0) + dir));
        res[ri]=r;
        state.party[i]={...state.party[i],resources:res};
        save();this._render();
      }
  },


  // ── Party-wide skills overview ──────────────────────────────────────────
  // Inspects each character's saved skill modifier and infers proficiency
  // level by comparing it against (ability mod) + (k × prof bonus). Returns
  // 'expert' / 'proficient' / 'half' / null per skill per character.
  _classifyCharSkill(c, skillKey){
    const sh = c.sheet || {};
    const skills = sh.skills || {};
    const ab = c.abilities || {};
    const SKILL_AB = {
      acrobatics:'dex', animalHandling:'wis', arcana:'int', athletics:'str',
      deception:'cha', history:'int', insight:'wis', intimidation:'cha',
      investigation:'int', medicine:'wis', nature:'int', perception:'wis',
      performance:'cha', persuasion:'cha', religion:'int',
      sleightOfHand:'dex', stealth:'dex', survival:'wis',
    };
    const skillMod = skills[skillKey];
    if (typeof skillMod !== 'number') return null;
    const abVal = ab[SKILL_AB[skillKey]];
    if (typeof abVal !== 'number') return null;
    const abMod = Math.floor((abVal - 10) / 2);
    // Default proficiency bonus if the sheet doesn't carry one — derive from
    // any saved level, fall back to +2.
    let prof = sh.profBonus;
    if (typeof prof !== 'number'){
      const lvl = c.level || sh.level || 1;
      prof = 2 + Math.floor((Math.max(1, lvl) - 1) / 4);
    }
    const diff = skillMod - abMod;
    if (diff <= 0) return null;                           // no proficiency
    if (diff === Math.floor(prof / 2)) return 'half';     // Jack of All Trades
    if (diff === prof) return 'proficient';
    if (diff >= prof * 2) return 'expert';
    // Off-by-one or partial bonuses (e.g. magic items): treat as proficient.
    if (diff < prof) return 'half';
    return 'proficient';
  },

  _openPartySkills(){
    const SKILL_LABELS = {
      acrobatics:'Acrobatics (DEX)', animalHandling:'Animal Handling (WIS)',
      arcana:'Arcana (INT)', athletics:'Athletics (STR)', deception:'Deception (CHA)',
      history:'History (INT)', insight:'Insight (WIS)', intimidation:'Intimidation (CHA)',
      investigation:'Investigation (INT)', medicine:'Medicine (WIS)', nature:'Nature (INT)',
      perception:'Perception (WIS)', performance:'Performance (CHA)', persuasion:'Persuasion (CHA)',
      religion:'Religion (INT)', sleightOfHand:'Sleight of Hand (DEX)',
      stealth:'Stealth (DEX)', survival:'Survival (WIS)',
    };
    const skillKeys = Object.keys(SKILL_LABELS);

    // Gather { skillKey: [{character, level}] } in alphabetical character order.
    const bySkill = {};
    skillKeys.forEach(k => bySkill[k] = []);
    state.party.forEach(c => {
      skillKeys.forEach(k => {
        const lvl = this._classifyCharSkill(c, k);
        if (lvl) bySkill[k].push({c, lvl});
      });
    });
    // Skills no one has → list separately at the end.
    const covered = skillKeys.filter(k => bySkill[k].length);
    const uncovered = skillKeys.filter(k => !bySkill[k].length);

    const LEVEL_RANK = { expert:0, proficient:1, half:2 };
    const LEVEL_BADGE = {
      expert:     '<span class="ps-badge expert" title="Expertise (×2 prof)">◉ Expert</span>',
      proficient: '<span class="ps-badge prof"   title="Proficient">● Prof</span>',
      half:       '<span class="ps-badge half"   title="Half proficiency (Jack of All Trades / Remarkable Athlete)">◐ Half</span>',
    };

    const renderRow = (k) => {
      const entries = bySkill[k].slice().sort((a,b) =>
        LEVEL_RANK[a.lvl] - LEVEL_RANK[b.lvl] || a.c.name.localeCompare(b.c.name)
      );
      const chips = entries.map(({c, lvl}) =>
        `<span class="ps-chip ${lvl}"><span class="ps-chip-name">${esc(c.name)}</span>${LEVEL_BADGE[lvl]}</span>`
      ).join('');
      return `<div class="ps-row">
        <div class="ps-skill-name">${esc(SKILL_LABELS[k])}</div>
        <div class="ps-chips">${chips || '<span class="ps-empty">— No one</span>'}</div>
      </div>`;
    };

    const coveredHtml = covered.map(renderRow).join('');
    const uncoveredHtml = uncovered.length
      ? '<div class="ps-uncovered-head">Skills no one has trained:</div>'
        + '<div class="ps-uncovered">' + uncovered.map(k => esc(SKILL_LABELS[k])).join(', ') + '</div>'
      : '';

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:560px;max-width:94vw;max-height:82vh;display:flex;flex-direction:column;padding:18px 20px">
      <h3 style="margin:0 0 4px">Party Skills</h3>
      <div style="font-size:var(--fs-sm);color:var(--text-muted);margin-bottom:10px">
        Inferred from each character's skill modifier vs ability score and proficiency bonus.
        <span class="ps-badge expert" style="margin:0 2px">◉ Expert</span>
        <span class="ps-badge prof"   style="margin:0 2px">● Prof</span>
        <span class="ps-badge half"   style="margin:0 2px">◐ Half</span>
      </div>
      <div class="ps-list" style="flex:1;overflow-y:auto;padding-right:4px">${coveredHtml}${uncoveredHtml}</div>
      <div class="modal-actions" style="margin-top:14px"><button class="btn primary" id="ps-close">Close</button></div>
    </div>`;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.querySelector('#ps-close').addEventListener('click', close);
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    setTimeout(() => backdrop.querySelector('#ps-close')?.focus(), 30);
  },

  // PDF import flow: file picker → parseDDBeyondPdf → preview modal → apply.
  // Pulls in fields from a D&D Beyond character sheet PDF and writes them to
  // an existing or new party slot. The preview modal is fully editable so the
  // user can correct any mis-extracted fields before saving.
  // Kick off the 5e dataset and wait for it, with a ceiling so a slow or
  // offline load degrades to "imported without subclass/feats" rather than a
  // spinner that never ends. Resolves true when the data is actually there.
  _ensure5eData(timeoutMs){
    if (typeof _5eLoaded !== 'undefined' && _5eLoaded) return Promise.resolve(true);
    if (typeof load5eData !== 'function' || typeof on5eLoaded !== 'function'){
      return Promise.resolve(false);
    }
    showToast('Loading rules data…');
    try { load5eData(); } catch(e){ return Promise.resolve(false); }
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done){ done = true; resolve(v); } };
      on5eLoaded(() => finish(true));
      setTimeout(() => finish(typeof _5eLoaded !== 'undefined' && !!_5eLoaded),
                 Math.max(1000, timeoutMs || 6000));
    });
  },

  _importPdf(){
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf';
    inp.addEventListener('change', async ev => {
      const f = ev.target.files[0]; if (!f) return;
      // Subclass and feats are matched against the LOADED 5e data, and the
      // matchers return nothing at all when it is absent — silently, because
      // "the sheet didn't say" and "I couldn't look it up" produce the same
      // empty result. This panel never asked for that data, and none of the
      // panels that do (attacks, bestiary, loot, shop, Turn View) has to have
      // been opened, so importing from here dropped both fields every time.
      const ready = await this._ensure5eData(6000);
      showToast('Reading PDF…');
      try {
        const data = await parseDDBeyondPdf(f);
        // Say so rather than handing back a sheet with two fields quietly
        // missing. Everything else parsed fine and is still worth importing.
        if (!ready) data._noRulesData = true;
        this._showPdfPreview(data);
      } catch(err){
        console.error(err);
        showToast('PDF parse failed: ' + (err?.message || 'unknown'));
      }
    });
    inp.click();
  },

  _showPdfPreview(data){
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const slotOptions = state.party.map((p,i) =>
      `<option value="${i}"${(data.name && p.name.toLowerCase() === data.name.toLowerCase()) ? ' selected' : ''}>${esc(p.name)}</option>`
    ).join('') + '<option value="new">— New character —</option>';
    const ab = data.abilities || {};
    backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:520px;max-width:92vw">
      <h3>Import character sheet</h3>
      <p style="color:var(--text-muted);font-size:var(--fs-sm);margin:0 0 12px">Review the values pulled from the PDF and pick which party slot to apply them to. Anything that didn't extract cleanly can be edited before saving.</p>
      ${data._noRulesData ? `<p class="pdf-warn">⚠ The rules data didn't load, so <strong>subclass</strong> and <strong>feats</strong> were skipped — they are matched against it, not read off the sheet. Everything else below is fine. Set them in Manage Party → Edit details, or import again once the app has finished loading.</p>` : ''}
      ${(!data._noRulesData && !data.subclass && data.cls) ? `<p class="pdf-warn subtle">The sheet didn't name a <strong>subclass</strong> this importer could recognise. Set it in Manage Party → Edit details — the Features tab and the Turn View's reactions both depend on it.</p>` : ''}
      <div class="modal-fields">
        <div class="modal-field"><label>Apply to</label><select id="pdf-slot">${slotOptions}</select></div>
        <div class="modal-field"><label>Name</label><input id="pdf-name" type="text" value="${esc(data.name||'')}"></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div class="modal-field"><label>Class</label><input id="pdf-cls" type="text" value="${esc(data.cls||'')}"></div>
          <div class="modal-field"><label>Level</label><input id="pdf-lvl" type="number" value="${data.level||1}" min="1" max="20"></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div class="modal-field"><label>Race</label><input id="pdf-race" type="text" value="${esc(data.race||'')}"></div>
          <div class="modal-field"><label>Background</label><input id="pdf-bg" type="text" value="${esc(data.background||'')}"></div>
        </div>
        <!-- Subclass and feats used to be parsed silently and applied silently,
             so a miss was invisible AND uncorrectable from here: the only clue
             was their absence from the Features tab days later. They are the two
             fields the importer is least able to find, because they are matched
             against the 5e data rather than read off the sheet — which is
             exactly why they belong in the review step. -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div class="modal-field"><label>Subclass</label><input id="pdf-subclass" type="text" value="${esc(data.subclass||'')}" placeholder="Battle Master, Evocation, …"></div>
          <div class="modal-field"><label>Feats</label><input id="pdf-feats" type="text" value="${esc((data.feats||[]).join(', '))}" placeholder="Sentinel, War Caster, …"></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px">
          <div class="modal-field"><label>HP</label><input id="pdf-hp" type="number" value="${data.hp??''}"></div>
          <div class="modal-field"><label>HP Max</label><input id="pdf-hpmax" type="number" value="${data.hpMax??''}"></div>
          <div class="modal-field"><label>AC</label><input id="pdf-ac" type="number" value="${data.ac??''}"></div>
          <div class="modal-field"><label>Speed</label><input id="pdf-spd" type="number" value="${data.speed??''}"></div>
        </div>
        <div class="modal-field"><label>Initiative bonus</label><input id="pdf-init" type="number" value="${data.init??''}"></div>
        <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px">
          ${['str','dex','con','int','wis','cha'].map(k=>`<div class="modal-field"><label>${k.toUpperCase()}</label><input id="pdf-${k}" type="number" value="${ab[k]??''}"></div>`).join('')}
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="pdf-cancel">Cancel</button>
        <button class="btn primary" id="pdf-apply">Apply</button>
      </div>
    </div>`;
    document.body.appendChild(backdrop);
    const close = ()=>backdrop.remove();
    backdrop.querySelector('#pdf-cancel').addEventListener('click', close);
    backdrop.addEventListener('mousedown', e=>{ if (e.target===backdrop) close(); });
    backdrop.addEventListener('keydown', e=>{ if (e.key==='Escape') close(); });
    backdrop.querySelector('#pdf-apply').addEventListener('click', () => {
      const get = id => backdrop.querySelector('#'+id).value;
      const num = id => parseInt(get(id)) || 0;
      const slot = get('pdf-slot');
      // The character this is being applied over, if any. Needed so a partial
      // import can fall back to what's already there instead of erasing it.
      const prior = (slot === 'new') ? {} : (state.party[parseInt(slot)] || {});
      // Blank field → keep the existing value rather than 0. A blank HP box
      // used to import as 0 and drop the character unconscious on the spot;
      // blank ability boxes became 0, i.e. a -5 modifier on everything.
      const numKeep = (id, key) => {
        const raw = get(id).trim();
        if (raw === '') return prior[key];
        const n = parseInt(raw);
        return Number.isFinite(n) ? n : prior[key];
      };
      const abilKeep = (id, key) => {
        const raw = get(id).trim();
        if (raw === '') return (prior.abilities || {})[key];
        const n = parseInt(raw);
        return Number.isFinite(n) ? n : (prior.abilities || {})[key];
      };
      const data2 = {
        name: get('pdf-name').trim() || 'New Character',
        cls: get('pdf-cls').trim().toLowerCase() || 'fighter',
        level: num('pdf-lvl') || 1,
        race: get('pdf-race').trim(),
        background: get('pdf-bg').trim(),
        hp: numKeep('pdf-hp', 'hp'),
        hpMax: numKeep('pdf-hpmax', 'hpMax') ?? numKeep('pdf-hp', 'hp'),
        ac: num('pdf-ac') || prior.ac || 10,
        spd: num('pdf-spd') || prior.spd || 30,
        init: numKeep('pdf-init', 'init'),
        abilities: {
          str: abilKeep('pdf-str','str'), dex: abilKeep('pdf-dex','dex'),
          con: abilKeep('pdf-con','con'), int: abilKeep('pdf-int','int'),
          wis: abilKeep('pdf-wis','wis'), cha: abilKeep('pdf-cha','cha'),
        },
      };
      // Hit dice and the sheet aren't in the modal — they come straight from
      // the parser. Assign them ONLY when the import actually produced them.
      //
      // These used to be `data.hitDice || null` inside the literal above, and
      // the result was spread over the existing character. So re-importing a
      // PDF that extracted only the header fields — a scan, or the positional
      // fallback — replaced the sheet with null and destroyed that character's
      // skills, saves, spell slots, attacks, spells and bio in one click.
      // Confirmed by applying such an import over a populated character.
      if (data.hitDice) data2.hitDice = data.hitDice;
      if (data.sheet)   data2.sheet   = data.sheet;
      // Subclass and feats are matched against the 5e data, not read off the
      // sheet, so they miss more often than anything else here — hence the
      // editable boxes. Still only written when non-blank: clearing the box is
      // not how you delete a subclass, and a re-import that came up empty must
      // not wipe what the DM typed by hand.
      const sub = get('pdf-subclass').trim();
      if (sub) data2.subclass = sub;
      const feats = get('pdf-feats').split(',').map(s => s.trim()).filter(Boolean);
      if (feats.length) data2.feats = [...new Set([...(prior.feats || []), ...feats])];
      // Resource pools are DERIVED from class and level, so re-importing would
      // otherwise refill everything mid-session. Merge by name and keep the
      // current value of any pool that already exists — an import updates the
      // maximum, it doesn't hand back a spent rage.
      if (Array.isArray(data.resources) && data.resources.length){
        const have = Array.isArray(prior.resources) ? prior.resources : [];
        const merged = have.map(r => ({...r}));
        // Canonical comparison, not the raw string. An exact match let the
        // importer's name and the app's name for the SAME pool both survive —
        // a monk came out of an import holding Ki Points and Focus Points.
        const canon = n => (typeof sktCanonResource === 'function')
          ? sktCanonResource(n).toLowerCase() : String(n || '').trim().toLowerCase();
        data.resources.forEach(r => {
          const ex = merged.find(x => canon(x.name) === canon(r.name));
          if (ex){ ex.max = r.max; ex.current = Math.min(ex.current, r.max); }
          else merged.push({...r});
        });
        data2.resources = (typeof sktMergeResources === 'function')
          ? sktMergeResources(merged) : merged;
      }
      // Damage defenses parsed out of the sheet's "Defenses" line. Unioned with
      // whatever the DM already set by hand rather than replacing it, and only
      // written when the parse actually found types — otherwise a PDF with no
      // defenses line would silently clear chips someone had toggled on.
      ['resistances','immunities','vulnerabilities'].forEach(k => {
        if (!Array.isArray(data[k]) || !data[k].length) return;
        data2[k] = [...new Set([...(prior[k] || []), ...data[k]])];
      });
      if (slot === 'new'){
        state.party.push({
          id: uid(),
          icon: '⚔',
          pp: 10,
          inspiration: false, resources: [],   // data2 supplies derived pools when it has them
          ...data2,
        });
      } else {
        const i = parseInt(slot);
        const existing = state.party[i] || {};
        state.party[i] = { ...existing, ...data2 };
      }
      save();
      close();
      this._render();
      // Mirror HP/AC into combat slot if this PC is currently in combat.
      const idx = state.party.findIndex(p => p.name === data2.name);
      if (idx >= 0) syncPartyToCombat(idx);
      showToast('Imported: ' + data2.name);
    });
  },
});

// ── Death saves ───────────────────────────────────────────────────────────────
// In a fight they live on the combatant, where the combat tracker owns the
// dying rules; between fights on the party slot, in the same shape. One roll
// for both, used by the party card and the player's phone.
function sktDeathSaveHolder(pc){
  const ci = (typeof _findCombatantForPartyMember === 'function') ? _findCombatantForPartyMember(pc) : -1;
  return ci >= 0 ? state.combatants[ci] : pc;
}
// Hit dice by size. A multiclass character's come in separate pools — a
// Fighter 3 / Wizard 2 has three d10s and two d6s — kept on hitDice.pools
// beside the totals everything else reads (current, max, dieType). The card
// used to hold one number and one die, so that fighter spent five d10s.
// A single-class character has no pools: one is made from the totals. When
// the totals were edited by hand the pools are brought back in line with
// them — spent from the smallest dice, regained into the largest.
const _sktDieN = d => parseInt(String(d || 'd8').replace(/\D/g, ''), 10) || 8;
function sktHdPools(pc){
  const hd = pc && pc.hitDice; if (!hd || !hd.max) return [];
  const one = () => [{ die: hd.dieType || 'd8', max: +hd.max || 0, current: Math.max(0, Math.min(+hd.max || 0, +(hd.current ?? hd.max) || 0)) }];
  if (!Array.isArray(hd.pools) || hd.pools.length < 2) return one();
  const pools = hd.pools.map(p => ({ die: p.die, max: +p.max || 0, current: Math.max(0, Math.min(+p.max || 0, +p.current || 0)) }))
    .sort((a, b) => _sktDieN(b.die) - _sktDieN(a.die));
  if (pools.reduce((s, p) => s + p.max, 0) !== +hd.max) return one();
  let diff = Math.max(0, Math.min(+hd.max, +(hd.current ?? hd.max) || 0)) - pools.reduce((s, p) => s + p.current, 0);
  for (const p of (diff < 0 ? pools.slice().reverse() : pools)){
    if (!diff) break;
    const d = diff < 0 ? -Math.min(p.current, -diff) : Math.min(p.max - p.current, diff);
    p.current += d; diff -= d;
  }
  return pools;
}
// A spell slot spent for a use back: 2024 Wild Resurgence (a Wild Shape use,
// only with none left) and Font of Inspiration (a Bardic Inspiration). The
// lowest slot there is. These were buttons that did nothing — no slot gone,
// no use back. → { ok, lvl } or { ok: false, why }. Changes `pc` in place.
const SKT_SLOT_REGAIN = { 'Regain Wild Shape': 'Wild Shape', 'Regain Bardic Inspiration': 'Bardic Inspiration' };
function sktRegainBySlot(pc, pool){
  const r = ((pc && pc.resources) || []).find(x => x && x.name === pool);
  if (!r) return { ok: false, why: 'no ' + pool + ' to regain' };
  if (pool === 'Wild Shape' && (+r.current || 0) > 0) return { ok: false, why: 'it still has a Wild Shape use' };
  if ((+r.current || 0) >= (+r.max || 0)) return { ok: false, why: 'every ' + pool + ' use is already there' };
  const slots = (pc.sheet || {}).spellSlots || {};
  const lvl = Object.keys(slots).map(Number).filter(l => l >= 1 && (+(slots[l] || {}).total || 0) - (+(slots[l] || {}).expended || 0) > 0).sort((a, b) => a - b)[0];
  if (!lvl) return { ok: false, why: 'no spell slot left to spend' };
  pc.sheet = Object.assign({}, pc.sheet, { spellSlots: Object.assign({}, slots, { [lvl]: Object.assign({}, slots[lvl], { expended: (+slots[lvl].expended || 0) + 1 }) }) });
  r.current = (+r.current || 0) + 1;
  return { ok: true, lvl };
}
// What using a feature does beyond its own use and its action, for the ones
// that move another pool or a spell slot: Persistent Rage (every Rage use
// back), Font of Magic's Create Spell Slot (the points into a spent slot) and
// Convert Spell Slot (a slot into points, opts.level), Magical Cunning (Pact
// Magic slots back — half of them, rounded up, or all where it says so),
// Wild Resurgence's slot (a Wild Shape use for a level 1 slot). Each spent
// its use, from the sheet and in Turn View, and nothing else happened.
// Changes `pc` in place, the use spent too. → { ok, text }, { ok: false,
// why }, or null for a feature that isn't one of these.
function sktFeatureUse(pc, a, opts){
  if (!pc || !a) return null;
  const res = n => (pc.resources || []).find(x => x && x.name === n);
  const slots = (pc.sheet || {}).spellSlots || {};
  const own = a.resource ? res(a.resource) : null, cost = a.amount || 1;
  const setSlot = (l, ex) => { pc.sheet = Object.assign({}, pc.sheet, { spellSlots: Object.assign({}, pc.sheet.spellSlots, { [l]: Object.assign({}, pc.sheet.spellSlots[l], { expended: ex }) }) }); };
  const left = l => (+(slots[l] || {}).total || 0) - (+(slots[l] || {}).expended || 0);
  const go = (fn) => { if (own && (+own.current || 0) < cost) return { ok: false, why: 'no ' + a.resource + ' left' }; const r = fn(); if (r.ok && own) own.current = (+own.current || 0) - cost; return r; };
  if (/^Persistent Rage$/i.test(a.name)) return go(() => {
    const r = res('Rage'); if (!r) return { ok: false, why: 'no Rage to regain' };
    if ((+r.current || 0) >= (+r.max || 0)) return { ok: false, why: 'every Rage use is already there' };
    r.current = +r.max || 0;
    return { ok: true, text: 'regains every use of Rage (' + r.current + '/' + r.max + ')' };
  });
  const cs = /^Create Spell Slot \(level (\d)\)$/i.exec(a.name);
  if (cs) return go(() => {
    const l = +cs[1];
    if (!slots[l] || !((+slots[l].expended || 0) > 0)) return { ok: false, why: 'no spent level ' + l + ' spell slot to make' };
    setSlot(l, (+slots[l].expended || 0) - 1);
    return { ok: true, text: 'makes a level ' + l + ' spell slot (' + (left(l) + 1) + '/' + slots[l].total + ')' };
  });
  if (/^Convert Spell Slot$/i.test(a.name)) return go(() => {
    const sp = res('Sorcery Points'); if (!sp) return { ok: false, why: 'no Sorcery Points' };
    if ((+sp.current || 0) >= (+sp.max || 0)) return { ok: false, why: 'every Sorcery Point is already there' };
    const lv = Object.keys(slots).map(Number).filter(l => l >= 1 && left(l) > 0).sort((x, y) => x - y);
    const l = opts && opts.level != null ? +opts.level : lv[0];
    if (!lv.includes(l)) return { ok: false, why: lv.length ? 'no level ' + l + ' spell slot left' : 'no spell slot left' };
    setSlot(l, (+slots[l].expended || 0) + 1);
    const was = +sp.current || 0; sp.current = Math.min(+sp.max || 0, was + l);
    return { ok: true, text: 'spends a level ' + l + ' spell slot for ' + (sp.current - was) + ' Sorcery Point' + (sp.current - was === 1 ? '' : 's') + ' (' + sp.current + '/' + sp.max + ')' };
  });
  if (/^Magical Cunning$/i.test(a.name)){
    const pact = Object.keys(slots).map(Number).filter(l => slots[l] && slots[l].pact);
    if (!pact.length) return null;
    return go(() => {
      const all = /\bregain all\b/i.test(String(a.desc || ''));
      const total = pact.reduce((t, l) => t + (slots[l].pact === true ? (+slots[l].total || 0) : (+slots[l].pact || 0)), 0);
      let n = all ? total : Math.ceil(total / 2), got = 0;
      pact.forEach(l => {
        const s = slots[l], mine = s.pact === true ? (+s.total || 0) : (+s.pact || 0);
        const k = Math.min(n, Math.min(+s.expended || 0, mine));
        if (k > 0){ setSlot(l, (+s.expended || 0) - k); n -= k; got += k; }
      });
      if (!got) return { ok: false, why: 'no Pact Magic slot spent' };
      return { ok: true, text: 'regains ' + got + ' Pact Magic slot' + (got === 1 ? '' : 's') };
    });
  }
  // Arcane Recovery, Natural Recovery: spent slots worth up to half the
  // class level (rounded up), none above level 5 — opts.pick ({ level:
  // count }), or the highest first. Sorcerous Restoration: Sorcery Points,
  // up to half the sorcerer level. The use was spent and nothing came back —
  // and the sheet's Recover slots went with it.
  const clsLvl = k => (((pc.sheet || {}).classLevels || []).find(x => x && x.cls === k) || {}).level || +pc.level || 1;
  if (own && /^(Arcane|Natural) Recovery$/.test(a.resource || '') && /^(Arcane|Natural) Recovery$/.test(a.name)) return go(() => {
    const budget = Math.ceil(clsLvl(/^Arcane/.test(a.name) ? 'wizard' : 'druid') / 2);
    const spent = Object.keys(slots).map(Number).filter(l => l >= 1 && l <= 5 && (+slots[l].expended || 0) > 0).sort((x, y) => y - x);
    if (!spent.length) return { ok: false, why: 'no spent spell slot of level 5 or lower' };
    let pick = opts && opts.pick;
    if (!pick){ pick = {}; let b = budget; spent.forEach(l => { let n = 0; while (n < (+slots[l].expended || 0) && b >= l){ n++; b -= l; } if (n) pick[l] = n; }); }
    const used = Object.keys(pick).reduce((t, l) => t + l * pick[l], 0);
    if (!used || used > budget || Object.keys(pick).some(l => +l > 5 || pick[l] > (+(slots[l] || {}).expended || 0))) return { ok: false, why: 'slots worth up to ' + budget + ' levels, none above level 5' };
    Object.keys(pick).forEach(l => setSlot(l, (+slots[l].expended || 0) - pick[l]));
    return { ok: true, text: 'gets back ' + Object.keys(pick).map(Number).sort((x, y) => y - x).map(l => (pick[l] > 1 ? pick[l] + ' level ' + l + ' slots' : 'a level ' + l + ' slot')).join(' and ') };
  });
  if (own && /^Sorcerous Restoration$/i.test(a.name)) return go(() => {
    const sp = res('Sorcery Points'); if (!sp) return { ok: false, why: 'no Sorcery Points' };
    const want = Math.min((+sp.max || 0) - (+sp.current || 0), Math.max(1, Math.floor(clsLvl('sorcerer') / 2)));
    if (want <= 0) return { ok: false, why: 'every Sorcery Point is already there' };
    sp.current = (+sp.current || 0) + want;
    return { ok: true, text: 'regains ' + want + ' Sorcery Point' + (want === 1 ? '' : 's') + ' (' + sp.current + '/' + sp.max + ')' };
  });
  if (/^Wild Resurgence: Spell Slot$/i.test(a.name)) return go(() => {
    const ws = res('Wild Shape');
    if (!ws || !((+ws.current || 0) > 0)) return { ok: false, why: 'no Wild Shape use to spend' };
    if (!slots[1] || !((+slots[1].expended || 0) > 0)) return { ok: false, why: 'no spent level 1 spell slot' };
    ws.current = (+ws.current || 0) - 1;
    setSlot(1, (+slots[1].expended || 0) - 1);
    return { ok: true, text: 'spends a Wild Shape use (' + ws.current + '/' + ws.max + ') for a level 1 spell slot' };
  });
  return null;
}
// Relentless Endurance (an orc, a half-orc): "when you're reduced to 0 hit
// points but not killed outright, you can drop to 1 hit point instead", once
// a long rest. Its use spent, when there is one: true. Nothing did it — the
// orc went down, and its button spent the use for nothing.
function sktRelentless(pc){
  const r = ((pc && pc.resources) || []).find(x => x && x.name === 'Relentless Endurance');
  if (!r || !((+r.current || 0) > 0)) return false;
  r.current = (+r.current || 0) - 1;
  return true;
}
function sktHdSetPools(pc, pools){
  const hd = Object.assign({}, pc.hitDice);
  hd.current = pools.reduce((s, p) => s + p.current, 0);
  hd.max = pools.reduce((s, p) => s + p.max, 0);
  if (pools.length > 1) hd.pools = pools.map(p => ({ die: p.die, max: p.max, current: p.current })); else delete hd.pools;
  pc.hitDice = hd;
}
// " (pact)" on a level of Pact Magic slots, " (2 pact)" when only some of
// that level's are (a multiclass warlock's sharing it), "" otherwise.
function sktSlotPactTag(s){
  if (!s || !s.pact) return '';
  return s.pact === true || +s.pact >= +s.total ? ' (pact)' : ' (' + s.pact + ' pact)';
}
// "3d10 + 2d6", or "d8" for one pool.
function sktHdLabel(pc){
  const pools = sktHdPools(pc);
  return pools.length > 1 ? pools.map(p => p.max + p.die).join(' + ') : ((pools[0] || {}).die || 'd8');
}
// A long rest's hit dice: 2024 all of them; 2014 half the total (at least
// one), the largest dice first.
function sktHdLongRest(pc){
  const pools = sktHdPools(pc); if (!pools.length) return;
  const ed = ((pc.build && pc.build.edition) || pc.rules || '2024');
  let back = ed === '2024' ? Infinity : Math.max(1, Math.floor(pools.reduce((s, p) => s + p.max, 0) / 2));
  pools.forEach(p => { const n = Math.min(p.max - p.current, back); p.current += n; back -= n; });
  sktHdSetPools(pc, pools);
}

// "If your Exhaustion level is 6, you die" — both editions. Marked on the
// record that holds this character's death state (the fight's combatant, or
// the party slot between fights), at 0 HP, so the card says Dead and a long
// rest leaves them be. Setting level 6 used to toast "dies" and change nothing.
// Returns true when it killed them.
// Heroic Inspiration given: in the game log, with why when the DM said.
function sktInspLog(pc, why){
  if (!pc || typeof sktLogAdd !== 'function') return;
  sktLogAdd({ who: pc.name, pcId: pc.id, from: 'dm', kind: 'note', label: 'Heroic Inspiration', total: '✦', text: why ? String(why) : 'from the DM' });
}
function sktExhaustionDeath(pc){
  if (!pc || (+pc.exhaustion || 0) < 6 || !sktRuleOn('exhaustion')) return false;
  const h = sktDeathSaveHolder(pc);
  if (h.dead) return false;
  pc.hp = 0; pc.concentration = null; pc.rage = false; pc.rageRounds = null;
  h.dead = true; h.deathSaves = null; h.stable = false; h.hp = 0;
  return true;
}
function sktAddPartyDeathSave(pc, kind, n){
  const ds = Object.assign({ success: 0, fail: 0 }, pc.deathSaves);
  ds[kind] = Math.max(0, Math.min(3, (ds[kind] || 0) + n));
  pc.deathSaves = ds;
  if (ds.success >= 3){ pc.deathSaves = null; pc.stable = true; return 'stable'; }
  if (ds.fail >= 3){ pc.deathSaves = null; pc.dead = true; return 'dead'; }
  return null;
}
// A death save's d20: twice, the higher kept, when something gives
// advantage on death saves (Durable, Survivor…).
function sktDeathSaveD20(pc){
  const by = (((pc || {}).sheet || {}).rollAdv || []).filter(x => (x.on || []).includes('death')).map(x => x.label);
  const a = sktD(20); if (!by.length) return { nat: a, note: '' };
  const b = sktD(20);
  return { nat: Math.max(a, b), note: ' (advantage, ' + by.join(', ') + ': ' + a + ' / ' + b + ')' };
}
// given: the d20 rolled at the table (advantage, if any, already taken).
function sktRollDeathSave(pc, given){
  const d = given >= 1 ? { nat: Math.min(20, Math.round(given)), note: ' (rolled at the table)' } : sktDeathSaveD20(pc), nat = d.nat;
  const C = panelDefs.combat;
  const ci = (typeof _findCombatantForPartyMember === 'function') ? _findCombatantForPartyMember(pc) : -1;
  const kind = nat >= 10 ? 'success' : 'fail';
  let outcome = null;
  if (nat === 20){
    if (ci >= 0 && C){ state.combatants[ci].deathSaves = null; C._applyHpDelta(ci, 1, null); }
    else {
      const pi = state.party.indexOf(pc);
      pc.deathSaves = null; pc.stable = false; pc.hp = 1;
      if (pi >= 0) syncPartyToCombat(pi);
    }
    return { nat, msg: '20 — natural 20, conscious at 1 HP.' + d.note };
  }
  outcome = (ci >= 0 && C) ? C._addDeathSave(state.combatants[ci].id, kind, nat === 1 ? 2 : 1)
                           : sktAddPartyDeathSave(pc, kind, nat === 1 ? 2 : 1);
  return { nat, outcome, msg: nat + ' — ' + (nat === 1 ? 'natural 1, two failures' : kind)
    + (outcome === 'stable' ? '. Stable.' : outcome === 'dead' ? '. Dead.' : '.') + d.note };
}

// The experience needed to reach a level (the handbook's table, both editions).
const SKT_XP_TABLE = [0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000, 85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000];
function sktXpFor(level){ return SKT_XP_TABLE[Math.max(1, Math.min(20, level)) - 1]; }
