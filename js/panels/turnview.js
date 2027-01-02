// ============================================================
// TURN VIEW — one surface for one creature's turn
// ============================================================
// Running a turn took four windows: the Combat Tracker for whose turn it is,
// the bestiary for what the creature can do, the Attack Runner to roll it, and
// the battle map for where everyone is standing. This is those four collapsed
// into the span of one turn.
//
// It OWNS NOTHING. Every number on it lives somewhere else and is read through
// to its owner:
//
//   order, initiative, whose turn, HP, conditions → state.combatants, and the
//     Combat Tracker's own methods for anything that mutates the order
//   resource pools                                → state.party[i].resources
//   positions                                     → battlemap's own tokens
//   stat blocks and attacks                       → the same parse the Attack
//                                                    Runner uses
//   damage                                        → combat._applyHpDelta, so
//                                                    resistances, immunities
//                                                    and concentration all
//                                                    still apply
//
// That is the whole design constraint. A turn view holding its own copy of the
// initiative order would be a second tracker that silently disagrees with the
// first, and the disagreement would surface mid-fight.

registerPanel('turnview', {
  title: 'Turn View', icon: '⚔',

  _log: [],
  _adv: 0,            // -1 disadvantage, 0 straight, +1 advantage — sticky for the turn
  _undo: null,        // one step back: HP, saves, pools, spent reactions
  _queue: null,       // an in-flight multiattack: one entry per swing
  _pending: null,     // {kind:'hit'|'move', …} — an outcome awaiting a decision
  _armed: null,       // combatant id the next roll will hit
  // Someone acting off their turn — a readied attack, a legendary action, a
  // monster the DM wants to swing before getting to it. The turn does not
  // move (that is what clicking a pip is for); only who this panel rolls for.
  // This is what the separate Attack Runner panel was for, and the one thing
  // it did that this panel didn't. Dropped as soon as the turn moves on.
  _actAs: null,
  // Tucked away until asked for: the six standard actions (Dash … Ready) and,
  // for a creature with attacks to roll, the "rolled it yourself" row. Both
  // were always on screen — nine buttons and a form above and below the
  // attacks that most turns never touch.
  _stdOpen: false,
  _manualOpen: false,
  _editInit: false,
  _mapBig: false,
  // Manual zoom over the automatic framing. 1 = fit the fight. Deliberately
  // per-session and not persisted: the frame follows whoever is acting, so a
  // zoom that made sense for one creature's turn is rarely right for the next
  // session's opening round.
  _mapZoom: 1,
  _MAP_ZOOMS: [0.5, 0.75, 1, 1.5, 2, 3, 4, 6],
  // Manual pan, in CELLS, on top of the automatic frame. Same reasoning as
  // the zoom: the auto frame is the right default and the wrong cage. Cleared
  // by ⊙ fit and whenever the turn moves on, because the frame re-centres on
  // the new actor and a pan carried over from someone else's turn is just an
  // offset nobody asked for.
  _panX: 0, _panY: 0,
  // The map's picture, or just the grid ('off') — a busy map can bury the
  // tokens in a thumbnail this size. It was 'auto/on/off' and every one drew
  // the picture.
  _artMode: 'on',
  _sig: null,
  _result: '',
  _resultLive: false,
  _drag: null,        // {id, from:{x,y}} while a token is being dragged

  mount(body){
    this._body = body;
    // The panel's width, kept by an observer: reading clientWidth during a
    // render forced a full layout each time (~24 ms a render in a big fight).
    this._bodyW = null;
    try {
      if (this._ro) this._ro.disconnect();
      if (typeof ResizeObserver === 'function'){
        // A narrower window isn't always a render: the strip re-centres on
        // whoever's turn it is when its width changes.
        this._ro = new ResizeObserver(es => { const e = es[es.length - 1]; if (!e) return;
          const was = this._bodyW; this._bodyW = e.contentRect.width;
          if (was != null && Math.round(was) !== Math.round(this._bodyW)) this._scrollInit(); });
        this._ro.observe(body);
      }
    } catch(e){}
    this._render();
    // An end-of-turn save already up in its corner comes in here.
    if ((panelDefs.combat?._condSaves || []).length) setTimeout(() => panelDefs.combat?._renderCondSaves?.(), 0);
    // Same-browser DM tab + player tab. Firebase covers separate devices;
    // this covers the second window on one laptop, where nothing goes over
    // the network at all.
    if (!this._promptWired){
      this._promptWired = true;
      window.addEventListener('storage', e => {
        if (e.key !== 'skt-prompt-v1') return;
        try { state.prompt = e.newValue ? JSON.parse(e.newValue) : null; } catch(err){ state.prompt = null; }
        this._onPromptChange();
      });
    }
    if (typeof on5eLoaded === 'function' && !(typeof _5eLoaded !== 'undefined' && _5eLoaded)){
      on5eLoaded(() => { if (this._body) this._render(); });
    }
    if (typeof load5eData === 'function') load5eData();
  },
  // Drop the kept map node with the panel — it holds a decoded background,
  // and a closed panel should not.
  // (its end-of-turn save cards go back to their corner)
  unmount(){ this._body = null; this._pending = null; this._mapNode = null; setTimeout(() => panelDefs.combat?._renderCondSaves?.(), 0); },
  _renderCondSaves(){
    const C = panelDefs.combat, html = C && typeof C._condSaveCards === 'function' ? C._condSaveCards() : '';
    return html ? `<div class="tv-condsaves">${html}</div>` : '';
  },

  menuItems(){
    return [
      { label: 'Refresh from the tracker', icon: 'i-refresh', run: () => this._render() },
      { label: 'Clear the log', icon: 'i-trash', run: () => { this._log = []; this._render(); } },
      { label: this._artMode === 'off' ? 'Show the map picture' : 'Hide the map picture (grid only)', icon: 'i-map', run: () => {
          this._artMode = this._artMode === 'off' ? 'on' : 'off';
          this._render();
        } },
    ];
  },

  // ─── Sync ─────────────────────────────────────────────────────────────────
  // Called from save(), i.e. after any change anywhere. Same cheap-signature
  // trick the Attack Runner uses: build a string of only what this panel
  // displays and do nothing the vast majority of the time. Without it, ending
  // a turn in the Combat Tracker would leave this panel showing the previous
  // creature — the exact desync the "owns nothing" rule exists to prevent.
  _combatSig(){
    // The whole turn economy, not just the reaction. action/bonus/dodging and
    // the legendary pool were missing, so a change to any of them from
    // ANOTHER surface — a second DM device, a sync — left this panel showing
    // a pip that disagreed with the tracker. Its own clicks re-render
    // directly, which is why it looked fine.
    return String(state.activeCombatantId) + '#' + (state.combatRound || 0) + '#'
      + (state.combatants || []).map(c =>
          [c.id, c.name, c.hp, c.hpMax, c.ac, c.initiative, c.isPC ? 1 : 0,
           c.reactionUsed ? 1 : 0, c.actionUsed ? 1 : 0, c.bonusUsed ? 1 : 0,
           c.dodging ? 1 : 0, c.disengaged ? 1 : 0, c.legendaryUsed || 0, c.hidden ? 1 : 0, c.dashes || 0, c.pounce ? 1 : 0, c.tshift ? 1 : 0, c.readied ? 1 : 0, c.stood || 0,
           c.helping ? c.helping.target : '',
           c.lair ? 1 : 0, c.lairUsed ? c.lairUsed.round + ':' + c.lairUsed.i : '',
           (c.conditions || []).join(',')].join('~')
        ).join('|')
      // What a character's phone sent the DM: a spell's saves to run, a damage
      // roll to apply. They arrive on the party record, not the combat one.
      + '#' + (state.party || []).map(p => p ? (p.castReq || []).map(r => r.id).join(',') + ':' + (p.rolls || []).map(r => (r && r.at || 0) + (r && (r.applied || r.dropped) ? 'x' : '')).join(',') : '').join('|');
  },
  // The battle map moved. Cheap by design: _placeTokens is ~1.3ms and the
  // full _render would throw away the reaction bar, an open picker and any
  // half-typed manual damage — none of which a token move should disturb.
  _syncFromMap(){
    if (!this._body) return;
    if (this._drag || this._pan) return;      // we are the one moving it
    // Invalidate FIRST, then pin: _holdFrame compares the frame we are showing
    // against the one the NEW positions would produce, and it can only do that
    // once the cache is gone. Pinning against stale data would leave the
    // existing offset untouched and the camera would drift after all.
    this._mapCache = null;
    // Same rule as dragging a token in this panel: someone moving a creature
    // on the battle map should not also move the camera here. Measured an
    // eight-cell move dragging the frame from 9,4 to 11,5 before this.
    this._holdFrame();
    this._placeTokens();
  },

  _syncFromCombat(){
    if (!this._body || this._applying) return;
    if (this._combatSig() === this._sig) return;
    // A new turn re-frames on a new creature, so a pan left over from the last
    // one is just an offset nobody asked for. Zoom is kept — that reads as a
    // preference for how close you like to sit.
    if (state.activeCombatantId !== this._panTurn){ this._panX = 0; this._panY = 0; this._actAs = null; }
    this._panTurn = state.activeCombatantId;
    this._render();
  },

  // Roll for someone off their turn, or (null) go back to whoever's turn it is.
  actAs(id){
    const c = id && this._order().find(x => x.id === id);
    const turn = this._turnOf();
    this._actAs = (c && (!turn || c.id !== turn.id)) ? c.id : null;
    if (this._armed && this._armed === this._actAs) this._armed = null;
    this._queue = null; this._pending = null;
    this._render();
  },

  // ─── Reading the tracker ──────────────────────────────────────────────────
  _order(){ return state.combatants || []; },
  // A creature that "hasn't taken a turn yet in the combat": the first
  // round, its place in the order still to come (Assassinate, a bugbear's
  // Surprise Attack).
  _notYetActed(t){
    if ((+state.combatRound || 1) !== 1 || !t) return false;
    const o = this._order(), i = o.findIndex(x => x.id === t.id), a = o.findIndex(x => x.id === state.activeCombatantId);
    return i >= 0 && a >= 0 && i > a;
  },
  _active(){
    const o = this._order();
    const as = this._actAs && o.find(c => c.id === this._actAs);
    if (as) return as;
    return o.find(c => c.id === state.activeCombatantId) || o[0] || null;
  },
  // Whose turn it actually is, whoever this panel is acting for.
  _turnOf(){
    const o = this._order();
    return o.find(c => c.id === state.activeCombatantId) || o[0] || null;
  },
  _partyOf(c){
    return (c && c.isPC) ? (state.party || []).find(p => p.id === c.id) || null : null;
  },
  _entryOf(c){
    const C = panelDefs.combat;
    return (C && typeof C.statBlockFor === 'function') ? C.statBlockFor(c) : null;
  },

  // Both live in js/core/utils.js — this parser had a byte-identical twin in
  // the Attack Runner, and the two panels have to agree about what "2d6+3"
  // means or the same attack rolls differently depending on where you click.
  _roll(dice){ return sktRollDice(dice); },
  _d(n){ return sktD(n); },

  // ─── Reactions ────────────────────────────────────────────────────────────
  // The table is generated by tools/extract-reactions.js out of data/class,
  // data/feats.json and data/spells — 5 reactions come from base classes, 79
  // from subclasses, 17 from feats. Class and level alone would find 5 of 101,
  // which is why subclass is read too.
  //
  // The six below are the ones with real mechanics here. Everything else is
  // offered, spent and logged for the DM to adjudicate: automating a hundred
  // features badly would be worse than automating six honestly.
  MECH: {
    // Damage-side: these change what lands.
    'Uncanny Dodge':    { when:'damage', halve:true },
    'Spirit Shield':    { when:'damage', reduce:[2,6], needs:'raging' },
    // A monk's: 1d10 + Dexterity modifier + monk level off the damage — 2024
    // against bludgeoning, piercing or slashing; 2014 against a ranged weapon.
    'Deflect Attacks':  { when:'damage', deflect:true, onlyTypes:['bludgeoning','piercing','slashing'] },
    'Deflect Missiles': { when:'damage', deflect:true, rangedOnly:true },
    'Absorb Elements':  { when:'damage', halve:true,
                          onlyTypes:['acid','cold','fire','lightning','thunder'] },
    // To-hit side: these can turn a hit into a miss, so the roll is re-tested.
    'Cutting Words':    { when:'tohit',  die:8 },
    'Defensive Duelist':{ when:'tohit',  pb:true },
    'Shield':           { when:'tohit',  ac:5, shield:true },
    'Arcane Deflection':{ when:'tohit',  ac:2 },
    // Disadvantage: reroll the d20 and keep the lower. Modelled rather than
    // approximated as a flat penalty because the two aren't the same shape —
    // disadvantage bites hardest in the middle of the range and barely at all
    // at the ends, and against a low AC it often changes nothing.
    'Warding Flare':    { when:'tohit', disadv:true },
    'Entropic Ward':    { when:'tohit', disadv:true },
    'Shadowy Dodge':    { when:'tohit', disadv:true },
    'Instinctive Charm':{ when:'tohit', disadv:true },
    // Reroll: a fresh d20, not the lower of two. Silvery Barbs makes the
    // creature reroll and it must use the new roll even if it is better.
    // "a creature you can see within 60 feet of yourself succeeds on an
    // attack roll": an ally's hit as much as your own.
    'Silvery Barbs':    { when:'tohit', reroll:true, scope:'both', range:60 },
    // A goliath's Stone's Endurance: its own die and Constitution, off the
    // damage. A Battle Master's Parry: a superiority die and Dexterity (2024:
    // Strength or Dexterity). Offered, they did nothing to the hit.
    'Stone’s Endurance':{ when:'damage', ownDice:true },
    "Stone's Endurance":{ when:'damage', ownDice:true },
    'Parry':            { when:'damage', parry:true, pcOnly:true },
    // Hellish Rebuke: the hit lands, and the attacker makes a DEX save
    // against the caster's spell DC — 2d10 fire, 1d10 more a slot level
    // above 1st, half on a success. Offered, it only spent the reaction.
    'Hellish Rebuke':   { when:'damage', rebuke:{ dice:2, die:10, type:'fire', ab:'dex', per:1 } },
    'Second Chance':    { when:'tohit', reroll:true },
  },
  // A monster's Parry says how much it adds in its own text — "adds 2 to its
  // AC", "adds 3". Read rather than assumed, so a Bandit Captain and a
  // Githyanki Knight get their own numbers.
  // A character's own reaction with no entry above, read from its text: one
  // that gives resistance to the damage (Spectral Defense, Superior Hunter's
  // Defense, Elemental Rebuke) halves it; one that reduces the damage by its
  // dice (Interception, Soothe Pain) rolls them — for itself or for the
  // creature its text names. Offered, they did nothing to the hit.
  _featureMech(r, p){
    if (!r || r.from !== 'feature') return null;
    const t = String(r.note || '');
    // ("you or another creature": the one reacting as well as others)
    const where = { scope: /\byou or (?:another|a) creature\b/i.test(t) ? 'both' : this._scopeOf(t), range: this._rangeOf(t) };
    // ("attacks a target within 5 ft of you": someone else, that close —
    // Protection; "a creature … within 60 feet … makes a D20 Test": anyone)
    const near = /\b(?:attacks|hits) (?:a target|another creature) (?:other than you )?(?:that is )?within (\d+) (?:feet|ft)\b/i.exec(t);
    if (near){ where.scope = 'ally'; where.range = +near[1]; }
    else if (/\ba creature you can see within \d+ feet of (?:you|yourself) makes\b/i.test(t)) where.scope = 'both';
    // Taking a nearby creature's damage instead (Aura of the Guardian, Divine
    // Allegiance): "a creature within 10 feet of you" is someone else.
    if (/\bmagically take that damage, instead of that creature taking it\b|\bsubstitute your own health for that of the target creature\b/i.test(t))
      return Object.assign({}, where, { when: 'damage', takeInstead: true, scope: 'ally', range: this._rangeOf(t) || 5 });
    // Invisible once the damage is taken: Misty Escape (to the start of its
    // next turn), Fade Away (to the end).
    const iv = /\b(?:turn|become) invisible\b[^.]*?\buntil the (start|end) of your next turn\b|\bYou remain invisible until the (start|end) of your next turn\b/i.exec(t);
    if (iv && /\b(?:when|after) you take damage\b/i.test(t)) return Object.assign({ when: 'damage', invisible: (iv[1] || iv[2]).toLowerCase() }, where);
    // (only against the damage types it names: "when you take acid, cold, fire, lightning, or poison damage")
    const tl = /\b(?:take|takes|taking)\s+((?:(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)(?:,\s*(?:or\s+)?|\s+or\s+))*(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder))\s+damage/i.exec(t);
    if (tl) where.onlyTypes = tl[1].toLowerCase().split(/,\s*(?:or\s+)?|\s+or\s+/).filter(Boolean);
    if (/\b(?:resistance to (?:that|the|this|all of that attack's) (?:damage|instance)|resistance to the creature against that instance|halve the attack's damage)\b/i.test(t)) return Object.assign({ when: 'damage', halve: true }, where);
    // A die added to AC against the attack: Form of the Beast's tail (d8),
    // Warding Maneuver (1d8, for itself or someone within 5 ft).
    if (/\bAC equal to the number rolled\b|\bnumber rolled to the target's AC\b/i.test(t)){
      const dm = /\broll (?:a |1)d(\d+)\b/i.exec(t);
      if (dm) return Object.assign({ when: 'tohit', acDie: +dm[1] }, where);
    }
    // A cut to the damage from its own roll: Hadozee Dodge (d6 + PB), Vampire
    // Hunter (PB d6s, necrotic), Protective Field (a Psionic Energy die + INT,
    // at least 1), Song of Defense (five times the slot's level).
    const cAB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
    let cm = /\broll a d(\d+)\. Add your proficiency bonus to the number rolled, and reduce the damage\b/i.exec(t);
    if (cm) return Object.assign({ when: 'damage', cut: { n: 1, die: +cm[1], pb: true } }, where);
    cm = /\bRoll a number of d(\d+)s equal to your Proficiency Bonus, and add them together\b/i.exec(t);
    if (cm && /\bmitigate the damage\b/i.test(t)) return Object.assign({ when: 'damage', cut: { nPb: true, die: +cm[1] } }, where);
    cm = /\bexpend one ([A-Za-z' ]+?) die, roll the die, and reduce the damage taken by the number rolled plus your (strength|dexterity|constitution|intelligence|wisdom|charisma) modifier(?: \(minimum reduction of (\d+)\))?/i.exec(t);
    if (cm){
      const want = cm[1].toLowerCase(), pool = (((p || {}).resources) || []).find(x => x && String(x.name || '').toLowerCase().startsWith(want));
      return Object.assign({ when: 'damage', cut: { pool: pool ? pool.name : cm[1], ab: cAB[cm[2].toLowerCase()], min: +cm[3] || 0 }, res: pool ? pool.name : undefined, resN: 1 }, where);
    }
    cm = /\bexpend one spell slot and reduce that damage to you by an amount equal to (five|\d+) times the spell's slot level\b/i.exec(t);
    if (cm) return Object.assign({ when: 'damage', cut: { slotX: /five/i.test(cm[1]) ? 5 : +cm[1] }, slotCost: 1 }, where);
    if (r.dice && /\breduc(?:e|es|ing) (?:that |the |this )?damage\b[^.]*?\bby\b|\bdamage (?:you take |taken )?is reduced by\b/i.test(t)) return Object.assign({ when: 'damage', ownDice: true }, where);
    // Against the attack roll: a bonus to the target's AC (Glorious Defense's
    // Charisma, minimum +1; a metallic dragon's wings, the proficiency bonus),
    // a reroll forced (Runic Shield), the attack made to miss (Illusory Self;
    // Armor of Hexes on a d6 of 4 or more).
    const AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
    // Back at the attacker: a save against dice, half on a success (Wrath of
    // the Storm); damage equal to a class level (Storm's Fury, Pyromancer's
    // Fury, which ignores fire resistance); a condition on a failed save
    // (Chilling Retribution). Offered, they only spent the reaction.
    const meleeOnly = /\bhit by a melee attack\b/i.test(t);
    const rs = /\b(?:cause|force) the creature to make an? (strength|dexterity|constitution|intelligence|wisdom|charisma) saving throw\. The creature takes (\d+)d(\d+) ([a-z]+)(?: or [a-z]+)? damage[^.]*?on a failed saving throw, and half as much/i.exec(t);
    if (rs) return Object.assign({ when: 'damage', meleeOnly, rebuke: { dice: +rs[2], die: +rs[3], type: rs[4].toLowerCase(), ab: AB[rs[1].toLowerCase()], per: 0 } }, where);
    const rf = /\bdeal ([a-z]+) damage to the attacker\. The damage equals your ([a-z]+) level(, and ignores resistance)?/i.exec(t);
    if (rf) return Object.assign({ when: 'damage', meleeOnly, rebuke: { flat: rf[2].toLowerCase(), type: rf[1].toLowerCase(), ignoreRes: !!rf[3] } }, where);
    const rc = /\bforce the creature to make an? (strength|dexterity|constitution|intelligence|wisdom|charisma) saving throw against your spell save DC\. On a failed save, the target has the ([A-Za-z]+) condition until the end of your next turn\b/i.exec(t);
    if (rc) return Object.assign({ when: 'damage', meleeOnly, rebuke: { ab: AB[rc[1].toLowerCase()], cond: rc[2][0].toUpperCase() + rc[2].slice(1).toLowerCase() } }, where);
    const am = /\bbonus to (?:the target's|its|your|the creature's) AC (?:equal to|[^.]*\.\s*The bonus equals) your (strength|dexterity|constitution|intelligence|wisdom|charisma) modifier/i.exec(t);
    if (am){ const sc = ((p && p.abilities) || {})[AB[am[1].toLowerCase()]] || 10; return Object.assign({ when: 'tohit', ac: Math.max(1, Math.floor(sc / 2) - 5) }, where); }
    if (/\bbonus to (?:the target's|its|your|the creature's) AC equal to your proficiency bonus|\badd your proficiency bonus to your AC against that attack\b/i.test(t)) return Object.assign({ when: 'tohit', ac: +(((p || {}).sheet || {}).profBonus) || 2 }, where);
    if (/\bforce (?:the|that) (?:attacker|creature) to reroll\b/i.test(t)) return Object.assign({ when: 'tohit', reroll: true }, where);
    // Disadvantage on the attack (Protection, Greater Mark of Warding,
    // Divination Adept), or a die off it (Bend Luck's d4).
    if (/\bimpose disadvantage on (?:that|the) (?:attack|roll)|\bimpose disadvantage on (?:that|the) attack roll|\bgive that creature advantage or disadvantage\b/i.test(t)) return Object.assign({ when: 'tohit', disadv: true }, where);
    const pd = /\broll (?:a |one )?1?d(\d+) and apply the number rolled as a (?:bonus or (?:a )?)?penalty\b/i.exec(t);
    if (pd) return Object.assign({ when: 'tohit', die: +pd[1] }, where);
    const mo = /\broll a d(\d+)\. On a (\d+) or higher, the attack (?:instead )?misses\b/i.exec(t);
    if (mo) return Object.assign({ when: 'tohit', missDie: +mo[1], missOn: +mo[2] }, where);
    if (/\bthe attack automatically misses\b|\binterpose the illusory duplicate between the attacker and yourself\b/i.test(t)) return Object.assign({ when: 'tohit', autoMiss: true }, where);
    return null;
  },
  // A stat block's reaction that strikes back: "the hammerer makes a Hammer
  // attack against that creature" (a duergar's Engine of Pain), "one Bite or
  // Greatsword attack with advantage against the attacker" (a tanarukk's
  // Unbridled Fury), a 2024 pirate captain's Riposte ("adds 3 to its AC …
  // On a miss, the pirate makes one Rapier attack against the triggering
  // creature"). What it swings (the names, or "melee"), with advantage or
  // not, only if the attack then misses, and what sets it off: a hit, a miss,
  // either; a melee attack only; from within so many feet. Its reaction was
  // spent and the swing left to the DM — and most of them were never offered,
  // their trigger worded "hits it with an attack roll", not "hit by an attack".
  _counterOf(note){
    const t = String(note || '').replace(/ /g, ' ');
    const m = /\bmakes? (?:one |a |an )?([^.]{1,40}?) attack (with advantage )?against (?:the attacker|the triggering creature|that creature|that attacker|the creature)\b/i.exec(t);
    if (!m) return null;
    const trig = t.slice(0, m.index);
    if (!/\bhits?\b|\bhit by\b|\bmiss(?:es)?\b|\btak(?:es|ing) damage\b|\battack roll against (?:it|him|her)\b|\battack roll that would hit\b/i.test(trig)) return null;
    // (someone else's wound — a nosferatu's Bloodthirsty Slash, "a Bloodied
    // creature … takes damage" — is not its own)
    if (/\b(?:a|another) [^.]*?creature[^.]*?\b(?:takes damage|is dealt damage)\b/i.test(trig)) return null;
    const names = m[1].replace(/^(?:a|an|one)\s+/i, '').split(/\s+or\s+/i).map(x => x.trim().toLowerCase()).filter(Boolean);
    const hitT = /\bhits?\b|\bhit by\b|\btak(?:es|ing) damage\b|\battack roll that would hit\b/i.test(trig), missT = /\bmiss(?:es)?\b/i.test(trig) && !/\bOn a miss\b|\bIf the attack misses\b/i.test(trig);
    const w = /\bwithin (\d+) feet of (?:it|him|her|the [a-z]+)\b/i.exec(trig);
    return { names, adv: !!m[2], onMiss: /\bOn a miss\b|\bIf the attack misses\b/i.test(t),
      trig: /\bhits or misses\b|\bmakes an attack roll against\b/i.test(trig) ? 'any' : missT && !hitT ? 'miss' : 'hit',
      melee: /\bmelee (?:weapon )?attack\b/i.test(trig) && !/\bmelee or ranged\b/i.test(trig), within: w ? +w[1] : null };
  },
  // The attack it strikes back with: the first of the names it has, or its
  // first melee attack for "a melee weapon attack".
  _counterAi(c, ctr){
    const L = this._attacksFor(c) || [];
    for (const n of (ctr && ctr.names) || []){
      if (/^melee(?: weapon)?$/.test(n)){ const i = L.findIndex(a => a && !a.ranged && !a.save && !a.spell && (a.pc ? a.dmgText : (a.parts || []).length)); if (i >= 0) return i; continue; }
      const i = L.findIndex(a => a && String(a.name || '').toLowerCase().replace(/\s*\(.*$/, '').trim() === n);
      if (i >= 0) return i;
    }
    return -1;
  },
  _statBlockMech(r){
    let x = this._statBlockMech0(r);
    // Only against what its trigger names: a bandit captain's or a knight's
    // Parry, a pirate captain's Riposte — "hit by a melee attack roll",
    // "against one melee attack"; a stone giant's Deflect Missile, a ranged
    // one. A Parry was offered against an arrow.
    if (x){
      const t = String(r.note || '');
      if (/\b(?:hit by|against) (?:one |a |an |the )?ranged (?:weapon )?attack\b/i.test(t)) x.rangedOnly = true;
      else if (/\b(?:hit by|against) (?:one |a |an |the )?melee (?:weapon )?attack\b/i.test(t)) x.meleeOnly = true;
    }
    const ctr = this._counterOf(r.note);
    if (ctr){ x = Object.assign(x || {}, { counter: ctr }); if (ctr.melee) x.meleeOnly = true; }
    return x;
  },
  _statBlockMech0(r){
    // (a named one's own: Duvessa Shane's, Sirac of Suzail's Parry — "adds 2
    // to her AC", "his AC"; 25 of them were nothing)
    const m = /adds?\s+(\d+)\s+to\s+(?:its|his|her|their)\s+AC/i.exec(String(r.note || ''));
    if (m) return { when:'tohit', ac: parseInt(m[1], 10) };
    // A 2024 mage's or lich's Protective Magic: "casts Counterspell or Shield
    // in response to the spell's trigger" — against a hit, the Shield. It
    // was offered with nothing to it.
    if (/\bcasts?\b[^.]*\bShield\b/.test(String(r.note || ''))) return { when:'tohit', ac: 5, shield: true };
    // A stat block's reaction that cuts the damage it takes: a 2024 stone
    // giant's Deflect Missile ("reduces the damage it takes from the attack
    // by 11 (1d10 + 6)"), a vampire warden's Resilient Flesh, a goliath
    // warrior's Stone's Endurance; "by half"; "to 0". Only against what its
    // trigger names — a ranged or a melee attack, Bludgeoning, Piercing, or
    // Slashing damage. Offered (when it was), it cut nothing.
    const t = String(r.note || '');
    const by = /\breduces? the damage\b[^.]*?\bby (?:\d+ \()?(\d+d\d+(?:\s*[+\-\u2212]\s*\d+)?)\)?/i.exec(t);
    const half = !by && /\breduces? the damage\b[^.]*?\bby half\b|\bhalves the (?:attack's |attack\u2019s )?damage\b/i.test(t);
    const zero = !by && !half && /\breduces? the damage\b[^.]*?\bto 0\b/i.test(t);
    if (!by && !half && !zero) return null;
    const x = by ? { when: 'damage', ownDice: true, dice: by[1].replace(/\s+/g, '').replace(/\u2212/g, '-') } : half ? { when: 'damage', halve: true } : { when: 'damage', zero: true };
    const ty = /\btakes ((?:[A-Za-z]+, )*[A-Za-z]+,? or [A-Za-z]+) damage\b/.exec(t);
    if (ty) x.onlyTypes = ty[1].toLowerCase().split(/,\s*(?:or\s+)?|\s+or\s+/).filter(Boolean);
    // ("if that damage is reduced to 0, the giant can redirect…": said)
    const rd = /\bif (?:that|the) damage is reduced to 0, ([^]*)$/i.exec(t);
    if (rd) x.atZero = rd[1].trim();
    return x;
  },
  // What a reaction spends, named to match the party tracker's own pools. In
  // this panel those ARE the party tracker's pools — spending here decrements
  // state.party[i].resources[j] and the party card repaints, because there is
  // only one copy of the number.
  // A Battle Master's maneuvers that a hit spends a Superiority Die on: the
  // die on the damage, then what it does. A save is the fighter's maneuver DC
  // (8 + proficiency + STR or DEX); a condition goes on the hit's queue, to
  // roll or to take from the table. The same in both editions' wording.
  // The spells a weapon's hit carries, cast as it lands (2024: "a Bonus
  // Action, which you take immediately after hitting"): the extra damage the
  // hit deals (and its die per slot level above the spell's), what the
  // target saves against (q, on the hit's queue), and what is only said.
  // `area`: a save around the target (Hail of Thorns), offered as a cast
  // spell's saves are. `blind`: Blinded with no save, a Con save each turn.
  HIT_SPELLS: {
    'Hail of Thorns':   { area: true, say: 'the target and each creature within 5 ft make a DC {dc} Dexterity save — offered with the spells’ saves' },
    'Searing Smite':    { extra: '1d6', type: 'fire', step: '1d6', say: 'at the start of each of its turns until the spell ends: {step} fire, then a DC {dc} Constitution save ends it' },
    'Thunderous Smite': { extra: '2d6', type: 'thunder', step: '1d6', q: { cond: 'Prone', ability: 'Str', push: 10 } },
    'Wrathful Smite':   { extra: '1d6', type: 'necrotic', step: '1d6', q: { cond: 'Frightened', ability: 'Wis', dur: { kind: 'rounds', left: 10 }, repeat: true } },
    'Ensnaring Strike': { q: { cond: 'Restrained', ability: 'Str', dur: { kind: 'rounds', left: 10 }, conc: true }, say: 'a Large or larger creature has advantage on the save; restrained, it takes {step} piercing at the start of each of its turns' },
    'Shining Smite':    { extra: '2d6', type: 'radiant', step: '1d6', say: 'until the spell ends, attack rolls against it have advantage and it can’t be invisible' },
    'Blinding Smite':   { extra: '3d8', type: 'radiant', step: '1d8', blind: true },
    'Staggering Smite': { extra: '4d6', type: 'psychic', step: '1d6', q: { cond: 'Stunned', ability: 'Wis', dur: { kind: 'end-next' } } },
    'Banishing Smite':  { extra: '5d10', type: 'force', step: '1d10', say: 'if that leaves it at 50 hit points or fewer: a DC {dc} Charisma save or it is banished until the spell ends' },
  },
  // "2d6" and a 1d6 for each of `up` levels above: "4d6".
  _upDice(base, step, up){
    const a = /^(\d+)d(\d+)$/.exec(String(base || '')), b = /^(\d+)d(\d+)$/.exec(String(step || ''));
    if (!a || !up || up < 1) return base || '';
    if (!b || b[2] !== a[2]) return base + ' + ' + (b ? (+b[1] * up) + 'd' + b[2] : '');
    return (+a[1] + (+b[1]) * up) + 'd' + a[2];
  },
  MANEUVERS: {
    'Trip Attack':        { save: 'Str', cond: 'Prone', large: true },
    'Menacing Attack':    { save: 'Wis', cond: 'Frightened', dur: 'end-next' },
    'Pushing Attack':     { save: 'Str', large: true, push: 15 },
    'Disarming Attack':   { save: 'Str', say: 'on a failed Strength save, it drops one object of your choice that it’s holding' },
    'Goading Attack':     { save: 'Wis', say: 'on a failed Wisdom save, disadvantage on attacks against anyone but you until the end of your next turn' },
    'Distracting Strike': { distract: true, say: 'the next attack against it by someone else has advantage, before the start of your next turn' },
    'Maneuvering Attack': { say: 'a willing ally can use its reaction to move half its Speed without provoking an opportunity attack from the target' },
    'Sweeping Attack':    { sweep: true },
  },
  COST: {
    'Cutting Words':   { res:'Bardic Inspiration', n:1 },
    'Absorb Elements': { slot:1 },
    'Silvery Barbs':   { slot:1 },
    'Shield':          { slot:1 },
    'Spirit Shield':   { needs:'raging' },
    'Parry':           { res:'Superiority Dice', n:1 },
    'Hellish Rebuke':  { slot:1 },
    'Lucky':           { res:'Luck Points', n:1 },
  },

  _rxTable(){ return (typeof window !== 'undefined' && window.SKT_REACTIONS) || null; },

  // Proficiency bonus from level, for the handful of reactions that add it.
  _pb(lvl){ return 2 + Math.floor(Math.max(1, lvl || 1) - 1) / 4 | 0; },

  // Everything this creature could spend a reaction on, and where each came
  // from. A wrong guess by the derivation shows up as a visible chip rather
  // than silently shaping the prompt.
  _reactionsFor(c){
    const T = this._rxTable();
    if (!T) return [];
    const out = [];
    const p = this._partyOf(c);
    if (p){
      const sheet = p.sheet || {};
      const cls = String(p.cls || sheet.class || '').trim().toLowerCase();
      const sub = String(p.subclass || '').trim().toLowerCase();
      const lvl = parseInt(p.level || sheet.level || 0) || 0;
      // A character from the builder lists its own reactions, by its edition:
      // the table below is the 2014 books', so a 2024 monk read "Deflect
      // Missiles" and a 2024 rogue's Uncanny Dodge could be missed.
      const own = p.build && Array.isArray(sheet.activations)
        ? (typeof sktShownActivations === 'function' ? sktShownActivations(sheet.activations) : sheet.activations).filter(a => a && a.action === 'Reaction') : null;
      if (own) own.forEach(a => out.push({ name: a.name, note: a.desc || '', from: 'feature', scope: 'self', range: null,
        dice: a.dice || undefined, res: a.resource || undefined, resN: +a.amount || 1 }));
      if (!own) T.classes.forEach(r => {
        if (r.cls.toLowerCase() === cls && r.lvl <= lvl) out.push({ ...r, from:'class' });
      });
      // Matched the same fuzzy way the Party panel's Features tab matches, so
      // "Circle of the Moon", "Moon" and "circle of the moon" all resolve.
      // Exact equality meant a DM who typed the full name got no subclass
      // reactions at all — 79 of the 101 in the table.
      const normSub = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const subN = normSub(sub);
      const subHit = rs => {
        const n = normSub(rs);
        return !!n && !!subN && (n === subN || n.includes(subN) || subN.includes(n));
      };
      if (!own) T.subclasses.forEach(r => {
        if (r.cls.toLowerCase() === cls && subHit(r.sub) && r.lvl <= lvl)
          out.push({ ...r, from:'subclass' });
      });
      // Feats aren't a structured field anywhere in the app — the closest thing
      // is the free-text "Features and Traits" box a PDF import fills. Matching
      // names against that text finds Defensive Duelist when it is written
      // down and finds nothing when it isn't, which is the honest answer.
      // sheet.bio.features, not sheet.features — the PDF importer nests the
      // free-text boxes under bio, so this read undefined on every character
      // and the whole features-text half of the match never ran. It looked
      // like it worked because p.feats usually carries the same names.
      const featText = String((sheet.bio && sheet.bio.features) || sheet.features || '')
                     + ' ' + (Array.isArray(p.feats) ? p.feats.join(' ') : '');
      if (featText.trim()){
        const hay = featText.toLowerCase();
        T.feats.forEach(f => { if (hay.includes(f.name.toLowerCase()) && !out.some(x => x.name === f.name)) out.push({ ...f, from:'feat' }); });
      }
      // Reaction spells can't come from class and level — they depend on what
      // this character actually has written down.
      const known = Array.isArray(sheet.spells) ? sheet.spells.map(s => String(s).toLowerCase()) : [];
      T.spells.forEach(sp => {
        if (known.includes(sp.name.toLowerCase())) out.push({ ...sp, from:'spell', scope:'self' });
      });
      // A Valor bard's die, held: Combat Inspiration — hit by an attack, roll
      // it and add it to AC against that attack (2014 and 2024 alike).
      const giver = p.bardicInspiration && p.bardicFrom ? (state.party || []).find(b => b.name === p.bardicFrom && b.id !== p.id) : null;
      if (giver && /valor/i.test(String(giver.subclass || ''))){
        const die = typeof p.bardicInspiration === 'string' ? p.bardicInspiration.replace(/^1?d/, 'd') : 'd6';
        out.push({ name: 'Combat Inspiration', from: 'bardic', scope: 'self', range: null, when: 'tohit', acDie: parseInt(die.slice(1), 10) || 6,
          note: 'When an attack hits you, roll the Bardic Inspiration die ' + giver.name + ' gave you (' + die + ') and add it to your AC against that attack.' });
      }
      out.forEach(r => { r._lvl = lvl; });
    } else {
      // A monster's reactions are printed in its stat block, so they are read
      // rather than derived — Parry, Snapping Bite, whatever the entry says.
      const raw = (this._entryOf(c) || {})._raw;
      this._rawList(raw, ['reactions', 'reaction']).forEach(r => {
        out.push({ name: r.name.replace(/\s*\(.*\)$/, ''), rawName: r.name, note: r.text, from:'stat block',
                   scope: this._scopeOf(r.text), range: this._rangeOf(r.text) });
      });
      // A spellcaster whose list has Shield (a 2014 mage's "1st level (4
      // slots): … shield"): its reaction, as a character's is. It had none.
      const sc = this._rawList(raw, ['special_abilities', 'trait']).concat(this._rawList(raw, ['actions', 'action'])).filter(t => /^(?:Innate )?Spellcasting\b/i.test(String(t.name || '')));
      if (sc.some(t => /\bshield\b(?!\s+of\b)/i.test(String(t.text || ''))) && !out.some(r => r.name === 'Shield'))
        out.push({ name: 'Shield', note: 'When it is hit by an attack: +5 AC until the start of its next turn, including against the triggering attack (a 1st-level slot).', from: 'spell', scope: 'self', range: null });
    }
    // Lucky (the feat): a Luck Point against an attack roll at you — 2024,
    // disadvantage on it; 2014, a d20 of yours and the lower kept. Not a
    // reaction: the reaction can be spent and this still offered. It was
    // only ever offered on the character's own misses.
    if (p && (p.resources || []).some(r => r && r.name === 'Luck Points'))
      out.push({ name: 'Lucky', note: 'When an attack roll is made against you, spend a Luck Point: it has disadvantage.', from: 'feat', scope: 'self', range: null, when: 'tohit', disadv: true, noReaction: true });
    // Everyone has these, monsters included.
    (T.universal || []).forEach(r => out.push({ ...r, from:'always', scope:'self' }));

    const seen = new Set();
    // (a monster's Parry is its stat block's AC, not a Battle Master's die;
    // a 2024 monk's Deflect Energy takes any damage type, not only B/P/S)
    const energy = p && (((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Deflect Energy' && !f.info);
    return out.filter(r => !seen.has(r.name) && seen.add(r.name))
              .map(r => { const m = this.MECH[r.name] && !(this.MECH[r.name].pcOnly && r.from !== 'feature') ? this.MECH[r.name] : null;
                // (a stat block's own numbers first: a goliath warrior's Stone's
                // Endurance is its 1d12 + 3, not a character's own die)
                const sb = r.from === 'stat block' ? this._statBlockMech(r) : null;
                const x = { ...r, key: r.name, ...(sb || m || this._featureMech(r, p) || {}) };
                if (energy && r.name === 'Deflect Attacks') delete x.onlyTypes;
                return x; });
  },

  // The loaded bestiary is the open5e-shaped normalisation, where a trait is
  // {name, desc} under `special_abilities` and a reaction is {name, desc} under
  // `reactions`. The 5etools shape — `trait`/`reaction` with `entries` — is
  // accepted too, so this doesn't break if the loader's normalisation changes.
  // Reading only one of the two was why the Ogre's stat block came out empty.
  _rawList(raw, names){
    if (!raw) return [];
    for (const n of names){
      const list = raw[n];
      if (Array.isArray(list) && list.length){
        // Through sktPlainEntries: this text is printed with esc(), so the
        // parser's inline markers would arrive as invisible control characters
        // and swallow the punctuation they stand for.
        return list.map(x => ({ name: sktPlainEntries(x.name || ''),
                                text: sktPlainEntries(x.desc != null ? x.desc : this._flatten(x.entries)) }));
      }
    }
    return [];
  },

  // A stat-block field as a readable line. The loader hands back strings for
  // some fields, arrays for the damage lists and an object for senses; an
  // empty array is the common case and must render as nothing, not as a label
  // with nothing after it.
  _plain(v){
    if (v == null) return '';
    if (Array.isArray(v)) return v.map(x => this._plain(x)).filter(Boolean).join(', ');
    if (typeof v === 'object'){
      // A reference ({name:'charmed'}, or the SRD API's {index, name, url})
      // is its name — keyed through, a condition immunity printed
      // "Name charmed".
      if (v.name != null && Object.keys(v).every(k => k === 'name' || k === 'index' || k === 'url')) return String(v.name).trim();
      return Object.keys(v).map(k => {
        const label = k.replace(/_/g, ' ').replace(/\b\w/g, m => m.toUpperCase());
        return label + ' ' + v[k];
      }).join(' · ');
    }
    return String(v).trim();
  },

  // 5etools markup → plain text, and the same trigger-scope reading the
  // extractor does, for the stat-block reactions it never sees.
  _flatten(entries){
    const parts = [];
    (function walk(n){
      if (Array.isArray(n)) n.forEach(walk);
      else if (n && typeof n === 'object'){ if (n.name) parts.push(n.name); Object.keys(n).forEach(k => { if (k !== 'name') walk(n[k]); }); }
      else if (typeof n === 'string') parts.push(n);
    })(entries);
    return parts.join(' ')
      .replace(/\{@(?:\w+)\s+([^}|]+)(?:\|[^}]*)?\}/g, '$1')
      .replace(/\s+/g, ' ').trim();
  },
  _rangeOf(txt){ const m = String(txt).match(/within (\d+) feet/i); return m ? parseInt(m[1], 10) : null; },
  _scopeOf(txt){
    const t = String(txt);
    const self = /hits you|against you|you are attacked|when you take damage|you suffer|reduced to 0 hit points/i.test(t);
    const allyIsAttacker = /another creature[^.]{0,30}(hits|attacks|makes an attack against) you/i.test(t);
    const ally = /another creature|you or a creature|an ally\b|other than you/i.test(t) && !allyIsAttacker;
    if (self && ally) return 'both';
    if (ally) return 'ally';
    if (self) return 'self';
    if (/makes an attack roll/i.test(t)) return 'both';
    return 'self';
  },

  // ─── Resource pools ───────────────────────────────────────────────────────
  _pool(c, name){
    const p = this._partyOf(c);
    return p && Array.isArray(p.resources) ? p.resources.find(r => r.name === name) || null : null;
  },
  // Lowest slot at or above `min` that still has a charge. One store only:
  // sheet.spellSlots. The "Spell Slots L1" resource pools this used to also
  // read are migrated into it on load — see migratePartySpellSlots.
  _slot(c, min){
    const p = this._partyOf(c);
    const slots = p && p.sheet && p.sheet.spellSlots;
    if (!slots) return null;
    for (let l = min; l <= 9; l++){
      const s = slots[l];
      if (s && (s.total || 0) - (s.expended || 0) > 0) return { slot:s, lvl:l };
    }
    return null;
  },
  // null when payable. A cost this app doesn't track is NOT a blocker —
  // returning a problem for it would refuse a reaction the character really
  // has just because nobody has typed the pool in.
  _costProblem(c, r){
    // A stat block's reaction with a limit: "(Recharge 5–6)" — spent until
    // the turn-start d6 brings it back; "(3/Day)".
    if (r && r.rawName && !c.isPC){
      if (/\(Recharge \d/i.test(r.rawName) && sktRuleOn('recharge') && (c.rechargeSpent || []).includes(r.rawName)) return 'not recharged';
      const pd = /\((\d+)\/Day\)/i.exec(r.rawName);
      if (pd && (+((c.usesSpent || {})[r.rawName]) || 0) >= +pd[1]) return 'none left today';
    }
    const k = this._costOf(r); if (!k) return null;
    const p = this._partyOf(c);
    if (k.needs === 'raging' && p && !p.rage) return 'not raging';
    if (k.res){ const pool = this._pool(c, k.res); if (pool && pool.current < (k.n || 1)) return 'no ' + k.res.toLowerCase(); }
    if (k.slot && p && (this._hasAnySlotTracking(p)) && !this._slot(c, k.slot) && !this._freeCast(c, r.name)) return 'no spell slot';
    // (no slots at all, only a species' or feat's free cast — and it's used)
    if (k.slot && p && !this._hasAnySlotTracking(p) && (p.freeUsed || {})[r.name]) return 'its free cast is used until a long rest';
    return null;
  },
  _hasAnySlotTracking(p){
    return !!(p.sheet && p.sheet.spellSlots && Object.keys(p.sheet.spellSlots).length);
  },
  _costLabel(c, r){
    const k = this._costOf(r); if (!k) return '';
    if (k.res){ const pool = this._pool(c, k.res); return pool ? `${k.res} ${pool.current}/${pool.max}` : k.res + ' (untracked)'; }
    if (k.slot){ const s = this._slot(c, k.slot); return s ? 'slot L' + s.lvl : (this._partyOf(c) && this._hasAnySlotTracking(this._partyOf(c)) ? 'no slot' : 'slot (untracked)'); }
    if (k.needs) return k.needs;
    return '';
  },
  // ── Activatable features ────────────────────────────────────────────────
  //
  // The reaction table above is hand-built from the rules data and keyed by
  // subclass. This is the other half, and it comes from the character's own
  // imported sheet: Flurry of Blows, Hand of Harm, Wild Shape — the things a
  // player spends a Focus Point or a use on. Deriving them per character means
  // no table to maintain and it works for a class nobody has written an entry
  // for yet. sktDeriveActivations lives in js/core/utils.js because the player
  // view needs the same list.
  //
  // Two ways an option is paid for, and a third that is free:
  //   - "expend 1 Focus Point" in the prose  -> spends that pool
  //   - "| Wild Shape: 3 / Long Rest"        -> spends a pool of the same name
  //   - neither                              -> costs only the action economy
  _activationsFor(c){
    const p = this._partyOf(c);
    if (!p || typeof sktDeriveActivations !== 'function') return [];
    // In a beast's body the druid's own options are not available — the same
    // reason _attacksFor swaps to the beast's attacks. Only those its text
    // says are used in the form (Combat Wild Shape: "while you are
    // transformed by Wild Shape … regain 1d8 hit points"), which a druid
    // could otherwise never press: it was hidden whenever it could be used.
    const inForm = !!this._wsOf(c);
    if (inForm && this._wsOf(c).poly) return [];   // (a beast's statistics: none of the character's features)
    let acts = [];
    try { acts = (typeof sktActivationsOf === 'function' ? sktActivationsOf(p) : sktDeriveActivations((p.sheet && p.sheet.bio && p.sheet.bio.features) || '')) || []; }
    catch(e){ return []; }
    return acts.map((a0, i) => {
      // Its own use spent: what restores it pays (a Soulknife's Psychic Whispers' die).
      const a = typeof sktActCost === 'function' ? sktActCost(p.resources, a0) : a0;
      const res = a.resource || (this._pool(c, a.name) ? a.name : '');
      return { ...a, i, res, pool: res ? this._pool(c, res) : null };
    }).filter(a => !inForm || /\bwhile you are transformed by Wild Shape\b/i.test(String(a.desc || '')));
  },
  // A feature that is used on a hit, from the hit's offers (_pcExtraOptions):
  // Stunning Strike, Hand of Harm, Divine Smite and Paladin's Smite, Fury of
  // the Small (a goblin's hit on something larger), and a
  // strike's extra damage with no action of its own (Psionic Strike, a Gloom
  // Stalker's Dreadful Strike). Not one with its own action to take first
  // (Giant's Might, Slayer's Prey, Elemental Cleaver).
  _onHitFeature(who, a){
    if (!who || !who.isPC || !a) return false;
    if (/^(Stunning Strike|Hand of Harm|Divine Smite|Paladin.s Smite|Fury of the Small|Giant Ancestry \((?:Fire|Frost|Hill)\))$/i.test(a.name)) return true;
    if (!/^(Free|Special|)$/i.test(String(a.action || ''))) return false;
    const sh = (this._partyOf(who) || {}).sheet || {};
    return (sh.extraDamage || []).some(x => x && x.dice && x.label === a.name);
  },
  // A creature's temporary hit points: a character's are on its party record.
  _tempOf(x){ const q = x && x.isPC ? this._partyOf(x) : null; return +((q || (state.combatants || []).find(y => y.id === (x && x.id)) || {}).tempHp) || 0; },
  // Which of action / bonus action / reaction this consumes, as the flag the
  // rest of the panel already tracks. Null for anything else — "Special" is
  // the sheet saying it does not fit the action economy, not an error.
  _actFlag(a){
    const s = String(a && a.action || '').toLowerCase();
    if (s === 'reaction') return 'reactionUsed';
    if (s === 'bonus action') return 'bonusUsed';
    // ("Magic": the sheet's word for a Magic action, Hand of Healing's)
    if (s === 'action' || s === 'magic action' || s === 'magic') return 'actionUsed';
    return null;
  },
  _actProblem(c, a){
    const flag = this._actFlag(a);
    // "In place of one attack of the Attack action" (2024 Breath Weapon): it
    // comes after the Action is already being spent on attacks.
    const inAttack = flag === 'actionUsed' && /^In place of one attack of the Attack action/i.test(String(a.desc || ''));
    if (flag && c[flag] && !inAttack && sktRuleOn('economy')){
      return flag === 'reactionUsed' ? 'already reacted'
           : flag === 'bonusUsed'    ? 'bonus action already used'
           : 'action already used';
    }
    // An untracked pool is not a blocker, for the same reason _costProblem
    // does not treat one as one: refusing something the character really has
    // because nobody typed the pool in would be worse than allowing it.
    if (a.pool && a.pool.current < (/^Lay on Hands$/i.test(a.name) ? 1 : (a.amount || 1))) return 'no ' + a.res.toLowerCase() + ' left' + (a.restore ? ', and no ' + String(a.restore.resource).toLowerCase() + ' to restore it' : '');
    if (/^Rage$/i.test(a.name) && c.isPC && (this._partyOf(c) || {}).rage) return 'already raging';
    return null;
  },
  // A feature that makes creatures save — Turn Undead, Radiance of the Dawn,
  // Land's Aid, Abjure Foes, Intimidating Presence, Quivering Palm: the save
  // from the feature's own text, for the area-save dialog. The ability, the
  // DC (8 + a modifier + proficiency where it says so; the spell save DC for
  // Channel Divinity and "your spell save DC"; a monk's 8 + WIS +
  // proficiency), the damage on a failure and whether a success halves it,
  // and the condition a failure inflicts. Null when the text gives no save
  // to run, or no DC to run it at. Used from the Turn View, these spent
  // their use and their action and nothing happened to anyone.
  _actSave(c, a){
    const p = this._partyOf(c);
    if (!p || !a || !/^(Action|Magic|Magic Action|Bonus Action)$/i.test(String(a.action || ''))) return null;
    const sh = p.sheet || {}, fl = sh.featureList || [];
    const f = fl.find(x => x && x.name === a.name) || fl.find(x => x && x.name === a.feature);
    const t = String((f && f.text) || a.desc || '').replace(/\s+/g, ' ');
    let block = t;
    // (the sheet's own one-line account when the feature's text names none:
    // Turn Undead's "Undead within 30 feet make a DC 15 Wisdom save…")
    const SV = /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) sav(?:ing throw|e)\b/i;
    if (!SV.test(block) && a.desc) block = String(a.desc);
    const sv = SV.exec(block);
    if (!sv) return null;
    // A table to roll on (Wild Surge): not one save to run.
    if (/ \| /.test(block)) return null;
    const AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
    const pb = +sh.profBonus || 2, mod = k => Math.floor(((+((p.abilities || {})[k]) || 10) - 10) / 2);
    const lvlOf = n => ((sh.classLevels || []).find(x => x && x.cls === String(n || '').toLowerCase()) || {}).level || +p.level || 1;
    let dc = null;
    const d8 = /DC (?:equals )?8 (?:plus|\+) your (\w+) modifier (?:and|\+|plus) (?:your )?Proficiency Bonus/i.exec(block)
            || /DC (?:equals )?8 (?:plus|\+) your Proficiency Bonus (?:and|\+|plus) your (\w+) modifier/i.exec(block);
    if (d8 && AB[d8[1].toLowerCase()]) dc = 8 + pb + mod(AB[d8[1].toLowerCase()]);
    else if (/spell save DC/i.test(block) || a.resource === 'Channel Divinity' || /Channel Divinity/.test(t)) dc = +sh.spellSaveDc || null;
    else if ((sh.classLevels || []).some(x => x && x.cls === 'monk') && /Focus Points?|Ki Points?|Monk|Martial Arts|Quivering/i.test(t + ' ' + a.name)) dc = 8 + pb + mod('wis');
    if (!dc) return null;
    // The damage a failure takes.
    const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
    let dice = '', type = '', m;
    if ((m = new RegExp('taking ' + T + ' damage equal to (\\d*d\\d+) plus your (\\w+) level', 'i').exec(block))){ dice = m[2] + '+' + lvlOf(m[3]); type = m[1]; }
    else if ((m = new RegExp('(?:taking|takes?|take) (\\d*d\\d+)(?: plus your (\\w+) level)? ' + T + ' damage', 'i').exec(block))){ dice = m[1] + (m[2] ? '+' + lvlOf(m[2]) : ''); type = m[3]; }
    else if ((m = /roll a number of d(\d+)s equal to your (\w+) modifier/i.exec(block)) && AB[m[2].toLowerCase()]) dice = Math.max(1, mod(AB[m[2].toLowerCase()])) + 'd' + m[1];
    // ("take force damage equal to two rolls of your Martial Arts die": the
    // Arms of the Astral Self's summoning)
    else if ((m = new RegExp('take ' + T + ' damage equal to (one|two|three|four) rolls? of your Martial Arts die', 'i').exec(block))){
      const ma = (sh.activations || []).find(x => /^Unarmed Strike \(Martial Arts\)/.test(x.name)), ml = lvlOf('monk'), e14 = this._edOf(c) === '2014';
      const die = (((ma && /d\d+/.exec(String(ma.dice || ''))) || [])[0]) || (e14 ? ['d4', 'd6', 'd8', 'd10'] : ['d6', 'd8', 'd10', 'd12'])[ml >= 17 ? 3 : ml >= 11 ? 2 : ml >= 5 ? 1 : 0];
      dice = { one: 1, two: 2, three: 3, four: 4 }[m[2].toLowerCase()] + die; type = m[1];
    }
    // (the sheet's line: Divine Spark's "4d8 + 4 radiant or necrotic")
    else if ((m = new RegExp('(\\d*d\\d+)(?: ?\\+ ?(\\d+))? ' + T, 'i').exec(block))){ dice = m[1] + (m[2] ? '+' + m[2] : ''); type = m[3]; }
    // (a damage the text puts its own way — a 2024 Breath Weapon's "takes 1d10
    // damage of the type determined by your Draconic Ancestry", rising at
    // levels 5, 11 and 17: the sheet's line, which has the dice and the type
    // for this character, "taking 2d10 lightning damage". Creambak's ran no saves.)
    let fromDesc = false;
    if (!dice && a.desc && String(a.desc) !== block && (m = new RegExp('(?:taking|takes?|take) (\\d*d\\d+) ' + T + ' damage', 'i').exec(String(a.desc)))){ dice = m[1]; type = m[2]; fromDesc = true; }
    if (dice && !type){ const ty = new RegExp(T + '(?: or ' + T + ')? damage', 'i').exec(block); if (ty) type = ty[1]; }
    // "The damage increases when you reach Druid level 10 (3d6) and 14 (4d6)."
    if (dice && !fromDesc){
      const L = lvlOf((sh.classLevels || [])[0] && sh.classLevels[0].cls);
      let die = (/^\d*d\d+/.exec(dice) || [''])[0];
      (block.match(/\b(\d+) \((\d+d\d+)\)/g) || []).forEach(x => { const q = /(\d+) \((\d+d\d+)\)/.exec(x); if (q && L >= +q[1] && /level/i.test(block)) die = q[2]; });
      dice = dice.replace(/^\d*d\d+/, die);
    }
    // What a failure inflicts: the shared reader, then 2024's "fails its
    // save, it has the Frightened and Incapacitated conditions".
    let cond = typeof sktSaveCondition === 'function' ? sktSaveCondition(block, block.search(/saving throw/i)) : null;
    if (!cond){
      const C = typeof SKT_HIT_CONDS !== 'undefined' ? SKT_HIT_CONDS : 'Frightened|Prone|Restrained|Stunned|Charmed|Incapacitated|Blinded|Poisoned|Paralyzed|Deafened|Grappled';
      // (and a text the shared reader leaves alone for its "one of the
      // following" — Abjure Foes' list of what a frightened target can do)
      const cm = new RegExp('(?:fails (?:its|the|this) save,? (?:it|the creature|the target) (?:has|is) (?:the )?|saving throw or (?:have|be|become) (?:the )?)(' + C + ')', 'i').exec(block);
      if (cm){ cond = { cond: cm[1].charAt(0).toUpperCase() + cm[1].slice(1).toLowerCase() }; const mn = /for (\d+) minutes?/i.exec(block); if (mn && +mn[1] <= 10) cond.dur = { kind: 'rounds', left: 10 * +mn[1] }; }
    }
    // Turned (Turn Undead): frightened, for its minute.
    if (!cond && /\b(?:are|is|be) turned\b/i.test(block)) cond = { cond: 'Frightened', dur: { kind: 'rounds', left: 10 } };
    // Turn Undead: only undead save (_turnTargets), with what they have
    // against it (rollSave's opts.turn); and what the cleric's level adds —
    // 2024's Sear Undead ("roll a number of d8s equal to your Wisdom modifier
    // … Each Undead that fails its saving throw … takes Radiant damage"),
    // 2014's Destroy Undead (CR 1/2 at 5th level, 1 at 8th, 2 at 11th, 3 at
    // 14th, 4 at 17th: destroyed outright on a failure).
    const turn = /^Turn Undead\b/i.test(String(a.name || ''));
    let destroyCr = null;
    if (turn){
      const has = re => fl.some(x => x && re.test(String(x.name || '')));
      if (has(/^Sear Undead\b/i) && !dice){ dice = Math.max(1, mod('wis')) + 'd8'; type = 'radiant'; }
      if (has(/^Destroy Undead\b/i)){ const L = lvlOf('cleric'); destroyCr = L >= 17 ? 4 : L >= 14 ? 3 : L >= 11 ? 2 : L >= 8 ? 1 : L >= 5 ? 0.5 : null; }
    }
    if (!dice && !cond) return null;
    return Object.assign({ ab: sv[1].slice(0, 3).toUpperCase(), dc, parts: dice ? [{ dice, type: type.toLowerCase() }] : [], half: turn ? false : /half as much|takes? half|save for half/i.test(block), cond: cond || null },
      turn ? { turn: true } : {}, destroyCr != null ? { destroyCr } : {});
  },
  // Who Turn Undead reaches: each undead within 30 feet (every undead, with no
  // tokens to measure), not the cleric's allies; the creature picked, if its
  // kind isn't known.
  _turnTargets(who){
    const C = panelDefs.combat;
    const undead = c => { const e = C && C.statBlockFor ? C.statBlockFor(c) : null, ty = e && (e._type || (e._raw || {}).type); return ty == null ? null : /undead/i.test(JSON.stringify(ty)); };
    const out = this._order().filter(c => c && !c.isPC && c.id !== who.id && !c.dead && (c.hp || 0) > 0 && undead(c) === true && (ft => ft == null || ft <= 30)(this._ftBetween(who, c))).map(c => c.id);
    const t = this._armed && this._armed !== who.id ? this._order().find(c => c.id === this._armed) : null;
    if (t && undead(t) === null && !out.includes(t.id)) out.push(t.id);
    return out;
  },
  async _useActivation(id, idx, typed){
    const who = this._order().find(c => c.id === id); if (!who) return;
    const a = this._activationsFor(who).find(x => x.i === +idx); if (!a) return;
    const problem = this._actProblem(who, a);
    if (problem){
      this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(problem)}.</span>`, true);
      return;
    }
    // Hunter's Mark or Hex already up (concentrating on it): pressed again, it
    // moves the mark to the creature picked — a Bonus Action, no use or slot.
    // It cast the spell again, spending a use of Favored Enemy.
    const mvSpell = who.isPC && /^(Hunter.s Mark|Hex)$/i.test(String(a.castSpell || '')) ? a.castSpell : null;
    const mvRec = mvSpell ? this._partyOf(who) : null;
    if (mvRec && mvRec.concentration === mvSpell && typed !== 'applied'){
      const mk = /^Hex$/i.test(mvSpell) ? 'hex' : 'hm';
      const mt = this._order().find(x => x.id === this._armed && x.id !== who.id && this._sideOf(x) !== this._sideOf(who) && !x.dead);
      if (!mt){ this._setResult(`<span class="dim">${esc(who.name)} is already concentrating on ${esc(mvSpell)} — pick the creature to move the mark to, on the right.</span>`, true); this._render(); return; }
      if (who.bonusUsed && sktRuleOn('economy')){ this._setResult(`<span class="dim">${esc(who.name)} can't move the mark — the Bonus Action is spent.</span>`, true); this._render(); return; }
      this._snapshot(`${who.name} · ${mvSpell} moves`);
      who.bonusUsed = true;
      who.marks = Object.assign({}, who.marks, { [mk]: { tgt: mt.id, name: mt.name, round: state.combatRound || 1 } });
      const txt = `<strong>${esc(who.name)}</strong> moves <strong>${esc(mvSpell)}</strong> to <strong>${esc(mt.name)}</strong> <span class="dim">(its Bonus Action; no use or slot)</span>.`;
      this._log.unshift(txt); this._setResult(txt, true);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    // Used on a hit, and offered under the hit once one lands: pressed here
    // it spent the Focus Point, the free smite or the use and did nothing —
    // and the hit's offer then had none left to spend.
    // A reaction the panel offers when it applies (Uncanny Dodge, Deflect
    // Attacks, Cutting Words, Shield…: MECH): pressed here, it spent the
    // reaction and halved, reduced or turned nothing — and the reaction was
    // gone when the hit came.
    const mech = who.isPC && typed !== 'applied' && /^reaction$/i.test(String(a.action || '')) ? this.MECH[a.name] : null;
    if (mech){
      this._setResult(`<span class="dim">${esc(a.name)} is offered when it applies — ${mech.when === 'damage' ? 'when ' + esc(who.name) + ' takes the damage of a hit' : 'when an attack roll would hit'}, before it lands. Nothing spent.</span>`, true);
      this._render(); return;
    }
    // Relentless Endurance happens by itself, as the orc drops to 0.
    if (who.isPC && /^Relentless Endurance$/i.test(a.name)){
      this._setResult(`<span class="dim">Relentless Endurance works by itself: dropped to 0 (not killed outright), ${esc(who.name)} is up at 1 hit point. Nothing spent.</span>`, true);
      this._render(); return;
    }
    // Used on a failed roll, and offered with it once one misses — a check's
    // (Tactical Mind, Psi-Bolstered Knack) on the DM's check dialog and the
    // player's roll card, a save's (Aberrant Dragonmark) on the save's.
    // Pressed here it spent the Second Wind use, the Psionic Energy die or
    // the once-a-rest mark, and added to nothing.
    const failD = String(a.desc || '').replace(/\s+/g, ' ');
    const onFail = /\b(?:when|if) you fail an ability check\b|\bafter failing a check with a skill or tool you.re proficient in\b/i.test(failD) ? 'check'
      : /\bwhen you (?:would )?fail an? (?:(?:strength|dexterity|constitution|intelligence|wisdom|charisma) )?saving throw\b/i.test(failD) ? 'saving throw' : '';
    if (who.isPC && typed !== 'applied' && onFail){
      this._setResult(`<span class="dim">${esc(a.name)} is used on a failed ${onFail} — it’s offered with the roll once one misses. Nothing spent.</span>`, true);
      this._render(); return;
    }
    if (who.isPC && typed !== 'applied' && this._onHitFeature(who, a)){
      this._setResult(`<span class="dim">${esc(a.name)} is used on a hit — it’s offered under the hit once one lands. Nothing spent.</span>`, true);
      this._render(); return;
    }
    // A spell slot for a use back (Regain Wild Shape, Regain Bardic
    // Inspiration): it spent nothing and gave nothing back.
    if (who.isPC && typeof SKT_SLOT_REGAIN !== 'undefined' && SKT_SLOT_REGAIN[a.name] && typeof sktRegainBySlot === 'function'){
      const p = this._partyOf(who); if (!p) return;
      // (tried on a copy first: a refusal leaves no undo step behind)
      const t = sktRegainBySlot(JSON.parse(JSON.stringify(p)), SKT_SLOT_REGAIN[a.name]);
      if (!t.ok){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(t.why)}.</span>`, true); this._render(); return; }
      this._snapshot(`${who.name} · ${a.name}`);
      const r = sktRegainBySlot(p, SKT_SLOT_REGAIN[a.name]);
      const pool = (p.resources || []).find(x => x.name === SKT_SLOT_REGAIN[a.name]) || {};
      this._setResult(`<strong>${esc(who.name)}</strong> spends a level ${r.lvl} spell slot and regains a use of ${esc(SKT_SLOT_REGAIN[a.name])} (${pool.current}/${pool.max}).`, true);
      save(); panelDefs.party?._render?.(); this._render();
      return;
    }
    // A feature that moves another pool or a spell slot (sktFeatureUse):
    // Persistent Rage, Font of Magic, Magical Cunning, Wild Resurgence's slot.
    if (who.isPC && typeof sktFeatureUse === 'function'){
      const p = this._partyOf(who);
      let opts = null;
      if (p && /^Convert Spell Slot$/i.test(a.name) && typed !== 'applied'){
        const sl = (p.sheet || {}).spellSlots || {}, lv = Object.keys(sl).map(Number).filter(l => l >= 1 && (+sl[l].total || 0) - (+sl[l].expended || 0) > 0).sort((x, y) => x - y);
        if (lv.length > 1 && typeof showModal === 'function'){
          const r = await showModal(a.name, [{ id: 'l', label: 'Spend which spell slot?', type: 'select', value: String(lv[0]), options: lv.map(l => ({ value: String(l), label: 'Level ' + l + ' → ' + l + ' Sorcery Point' + (l === 1 ? '' : 's') })) }], 'Convert');
          if (!r) return;
          opts = { level: +r.l };
        }
      }
      const t = p ? sktFeatureUse(JSON.parse(JSON.stringify(p)), a, opts) : null;
      if (t){
        if (!t.ok){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(t.why)}.</span>`, true); this._render(); return; }
        this._snapshot(`${who.name} · ${a.name}`);
        const r = sktFeatureUse(p, a, opts);
        const flag = this._actFlag(a); if (flag) who[flag] = true;
        this._log.unshift(`<strong>${esc(who.name)}</strong> — ${esc(a.name)}${a.action ? ' (' + esc(a.action) + ')' : ''} · ${esc(r.text)}`);
        this._setResult(`<strong>${esc(who.name)}</strong> uses <strong>${esc(a.name)}</strong> — ${esc(r.text)}.`, true);
        save(); panelDefs.party?._render?.(); panelDefs.combat?._render?.(); this._render();
        return;
      }
    }
    // Preserve Life: five times the cleric level in hit points, divided
    // among the creatures on the cleric's side under half their maximum — none
    // past half. It spent Channel Divinity and the action and healed nobody.
    if (who.isPC && /^Preserve Life$/i.test(a.name) && typed !== 'applied'){
      const p = this._partyOf(who), sh = (p && p.sheet) || {};
      const lvl = ((sh.classLevels || []).find(x => x && x.cls === 'cleric') || {}).level || (p && p.level) || 1;
      const budget = 5 * lvl, side = this._sideOf(who);
      const kind = x => { const r = (this._entryOf(x) || {})._raw; return String(r && r.type && (r.type.type || r.type) || '').toLowerCase(); };
      const can = this._order().filter(x => !x.dead && this._sideOf(x) === side && !/undead|construct/.test(kind(x)))
        .map(x => { const cb = state.combatants.find(y => y.id === x.id) || x; return { x, hp: +cb.hp || 0, cap: Math.max(0, Math.floor((+cb.hpMax || 0) / 2) - (+cb.hp || 0)) }; })
        .filter(e => e.cap > 0).sort((m, n) => m.hp - n.hp);
      if (!can.length){ this._setResult(`<span class="dim">${esc(who.name)} can't — no one on its side is under half its hit points.</span>`, true); this._render(); return; }
      let left = budget;
      const give = can.map(e => { const n = Math.min(e.cap, left); left -= n; return n; });
      let amts = give;
      if (typeof showModal === 'function'){
        const r = await showModal(a.name + ' — ' + budget + ' hit points to divide', can.map((e, k) => ({ id: 'h' + k, type: 'number', min: 0, max: e.cap, value: give[k],
          label: e.x.name + ' (' + e.hp + ' hp, up to ' + e.cap + ' — half its maximum)' })), 'Heal');
        if (!r) return;
        amts = can.map((e, k) => Math.max(0, Math.min(e.cap, Math.floor(+r['h' + k] || 0))));
      }
      const total = amts.reduce((t, n) => t + n, 0);
      if (total > budget){ this._setResult(`<span class="dim">${esc(who.name)} has only ${budget} hit points to divide (${total} asked).</span>`, true); this._render(); return; }
      if (!total){ this._setResult(`<span class="dim">${esc(who.name)} restores nothing.</span>`, true); this._render(); return; }
      this._snapshot(`${who.name} · ${a.name}`);
      if (a.pool) a.pool.current = Math.max(0, a.pool.current - (a.amount || 1));
      const flag = this._actFlag(a); if (flag) who[flag] = true;
      const C = panelDefs.combat, said = [];
      can.forEach((e, k) => {
        if (!amts[k]) return;
        const i = state.combatants.findIndex(y => y.id === e.x.id); if (i < 0 || !C) return;
        const was = +state.combatants[i].hp || 0;
        C._applyHpDelta(i, amts[k], null);
        said.push(esc(e.x.name) + ' +' + Math.max(0, (+state.combatants[i].hp || 0) - was));
      });
      const txt = `<strong>${esc(who.name)}</strong> uses <strong>${esc(a.name)}</strong>${a.pool ? ' · ' + esc(a.res) + ' ' + a.pool.current + '/' + a.pool.max : ''} — ${said.join(', ')} <span class="dim">(${total} of ${budget})</span>.`;
      this._log.unshift(txt); this._setResult(txt, true);
      save(); panelDefs.party?._render?.(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    // Inspiring Smite: 2d8 + the paladin level in temporary hit points,
    // divided however the paladin likes among those on its side (itself
    // too). It spent Channel Divinity and gave none.
    if (who.isPC && /^Inspiring Smite$/i.test(a.name) && typed !== 'applied'){
      const p = this._partyOf(who), sh = (p && p.sheet) || {};
      const lvl = ((sh.classLevels || []).find(x => x && x.cls === 'paladin') || {}).level || (p && p.level) || 1;
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': 2d8 + ' + lvl + ' temporary hit points to divide.', { title: a.name, confirmLabel: 'Roll it',
          input: { label: 'Their 2d8 roll (blank: roll it here)', min: 2, max: 16 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const rr = n != null ? { total: n, detail: '2d8 ' + n + ' (theirs)' } : sktRollDice('2d8');
      const pool = rr.total + lvl, side = this._sideOf(who);
      const can = this._order().filter(x => !x.dead && this._sideOf(x) === side);
      const even = Math.floor(pool / can.length), extraOne = pool - even * can.length;
      let amts = can.map((x, k) => even + (k < extraOne ? 1 : 0));
      if (typeof showModal === 'function'){
        const r = await showModal(a.name + ' — ' + pool + ' temporary hit points to divide', can.map((x, k) => ({ id: 't' + k, type: 'number', min: 0, max: pool, value: amts[k],
          label: x.name + ((this._tempOf(x)) ? ' (has ' + this._tempOf(x) + ')' : '') })), 'Give');
        if (!r) return;
        amts = can.map((x, k) => Math.max(0, Math.floor(+r['t' + k] || 0)));
      }
      const total = amts.reduce((t, v) => t + v, 0);
      if (total > pool){ this._setResult(`<span class="dim">${esc(who.name)} has only ${pool} temporary hit points to divide (${total} asked).</span>`, true); this._render(); return; }
      this._snapshot(`${who.name} · ${a.name}`);
      if (a.pool) a.pool.current = Math.max(0, a.pool.current - (a.amount || 1));
      const flag = this._actFlag(a); if (flag) who[flag] = true;
      const said = [];
      can.forEach((x, k) => {
        const v = amts[k]; if (!v) return;
        const q = x.isPC ? this._partyOf(x) : null, i = state.combatants.findIndex(y => y.id === x.id);
        const had = this._tempOf(x);
        if (v > had){ if (q) q.tempHp = v; else if (i >= 0) state.combatants[i] = Object.assign({}, state.combatants[i], { tempHp: v }); }
        said.push(esc(x.name) + ' ' + Math.max(v, had) + (v > had ? '' : ' (kept its own)'));
      });
      const txt = `<strong>${esc(who.name)}</strong> uses <strong>${esc(a.name)}</strong>${a.pool ? ' · ' + esc(a.res) + ' ' + a.pool.current + '/' + a.pool.max : ''} — temporary hit points: ${said.join(', ') || 'none given'} <span class="dim">(${esc(rr.detail || '2d8 ' + rr.total)} + ${lvl} = ${pool})</span>.`;
      this._log.unshift(txt); this._setResult(txt, true);
      save(); panelDefs.party?._render?.(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    // Cunning Action ("Dash, Disengage or Hide"), Nimble Escape ("Disengage
    // or Hide"): which one, taken as the Bonus Action. The button spent the
    // bonus action and did nothing — a rogue who used it to Disengage still
    // drew every opportunity attack, and a Dash didn't double her move.
    // Shield Master (2014): "If you take the Attack action on your turn, you
    // can use a bonus action to try to shove a creature within 5 feet of you
    // with your shield" — the shove, prone or away, for the Bonus Action.
    // Telekinetic: "telekinetically shove one creature you can see within 30
    // feet" — its Strength save against 8 + the proficiency bonus + the
    // feat's ability, or 5 ft toward or away. Each spent the Bonus Action and
    // moved nobody.
    const smShove = who.isPC && /\buse a bonus action to try to shove a creature within 5 feet of you with your shield\b/i.test(String(a.desc || ''));
    const tkShove = who.isPC && /\btelekinetically shove one creature you can see within 30 feet\b/i.test(String(a.desc || ''));
    if ((smShove || tkShove) && typed !== 'applied'){
      if (who.bonusUsed && sktRuleOn('economy')){ this._setResult(`<span class="dim">${esc(who.name)} has already used its Bonus Action this turn.</span>`, true); this._render(); return; }
      const opts = smShove ? ['prone', 'push'] : ['away', 'toward'];
      let pick = opts.includes(typed) ? typed : null;
      if (!pick && typeof showModal === 'function'){
        const r = await showModal(a.name, [{ id: 'k', label: smShove ? 'Shove it…' : 'Move it 5 ft…', type: 'select', value: opts[0],
          options: smShove ? [{ value: 'prone', label: 'Prone' }, { value: 'push', label: 'Away, 5 ft' }] : [{ value: 'away', label: 'Away from ' + who.name }, { value: 'toward', label: 'Toward ' + who.name }] }], smShove ? 'Shove' : 'Shove');
        if (!r) return;
        pick = opts.includes(r.k) ? r.k : null;
      }
      if (!pick) pick = opts[0];
      if (smShove){
        this._forceBonus = true;
        try { await this._grapple(who, pick); } finally { this._forceBonus = false; }
        return;
      }
      const t = this._order().find(x => x.id === this._armed);
      if (!t || t.id === who.id){ this._setResult('<span class="dim">Pick the creature to shove on the right first.</span>', true); this._render(); return; }
      const ft = this._ftBetween(who, t);
      if (ft != null && ft > 30){ this._setResult(`<strong>${esc(t.name)}</strong> is ${ft} ft away &mdash; Telekinetic reaches 30 ft.`, true); this._render(); return; }
      const p = this._partyOf(who) || {}, AB = p.abilities || {}, md = k => Math.floor(((+AB[k] || 10) - 10) / 2);
      const inc = Object.keys(((((p.build || {}).featChoices) || {})[a.feature || a.name] || {}).inc || {}).find(k => ['int', 'wis', 'cha'].includes(k));
      const ab = inc || ['int', 'wis', 'cha'].sort((x, y) => md(y) - md(x))[0];
      const dc = 8 + (+((p.sheet || {}).profBonus) || 2) + md(ab), C = panelDefs.combat;
      let total = null, detail = '', passed = null;
      if (t.isPC && typeof showConfirm === 'function'){
        const v = await showConfirm(t.name + ' resists ' + who.name + '’s Telekinetic shove: a Strength save, DC ' + dc + '.', { title: a.name, confirmLabel: 'Roll it', input: { label: 'Their save total (blank: roll it here)', min: -5, max: 40 } });
        if (v === false) return;
        if (typeof v === 'number'){ total = v; passed = v >= dc; detail = 'theirs'; }
      }
      if (passed == null){ const r = C.rollSave(t, 'str', dc, {}); total = r.total; detail = r.detail; passed = r.passed; }
      this._snapshot(`${who.name} · ${a.name} → ${t.name}`);
      this._spend(who, 'bonusUsed');
      let out = 'it holds its place';
      if (!passed){
        const B = this._bm(), tt = this._tokenFor(t), ct = this._tokenFor(who);
        const moved = B && B._body && tt && ct && typeof B.pushToken === 'function' ? B.pushToken(tt.id, { x: ct.x, y: ct.y }, pick === 'toward' ? -5 : 5, true) : 0;
        out = (moved ? 'moved ' + moved + ' ft ' : 'moved 5 ft (move its token) ') + (pick === 'toward' ? 'toward ' : 'away from ') + esc(who.name);
      }
      const txt = `<strong>${esc(who.name)}</strong> — ${esc(a.name)}: <strong>${esc(t.name)}</strong>’s STR save <strong>${total == null ? '—' : total}</strong>${detail ? ` <span class="dim">(${esc(detail)})</span>` : ''} vs DC ${dc} &mdash; ${out}.`;
      this._setResult(txt, true); this._log.unshift(txt);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    // Mighty Impel (Path of the Giant, 10th level): "As a bonus action while
    // raging, you can choose one Medium or smaller creature within your reach
    // and move it to an unoccupied space you can see within 30 feet of
    // yourself. An unwilling creature must succeed on a Strength saving throw
    // (DC equals 8 + your proficiency bonus + your Strength modifier)" — the
    // save (an ally on its side is willing), then the throw. It spent the
    // Bonus Action raging or not, and threw nobody.
    if (who.isPC && /\bmove it to an unoccupied space you can see within 30 feet of yourself\b/i.test(String(a.desc || '')) && typed !== 'applied'){
      const p = this._partyOf(who) || {}, C = panelDefs.combat;
      const no = m => { this._setResult(`<span class="dim">${m}</span>`, true); this._render(); };
      if (!p.rage) return no(esc(who.name) + ' can’t — only while raging.');
      if (who.bonusUsed && sktRuleOn('economy')) return no(esc(who.name) + ' has already used its Bonus Action this turn.');
      const t = this._order().find(x => x.id === this._armed);
      if (!t || t.id === who.id) return no('Pick the creature to throw on the right first.');
      const big = (((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Demiurgic Colossus' && !f.info);
      if (typeof sktSizeRank === 'function' && sktSizeRank(t) > sktSizeRank({ size: big ? 'Large' : 'Medium' })) return no('<strong>' + esc(t.name) + '</strong> is too big to throw — ' + (big ? 'Large' : 'Medium') + ' or smaller.');
      const ft = this._ftBetween(who, t), reach = this._reachOf(who);
      if (ft != null && ft > reach) return no('<strong>' + esc(t.name) + '</strong> is ' + ft + ' ft away — out of ' + esc(who.name) + '’s reach (' + reach + ' ft).');
      const md = k => Math.floor(((+((p.abilities || {})[k]) || 10) - 10) / 2), dc = 8 + (+((p.sheet || {}).profBonus) || 2) + md('str');
      const willing = this._sideOf(t) === this._sideOf(who);
      let line = '', moved = willing;
      if (!willing){
        let total = null, detail = '', passed = null;
        if (t.isPC && typeof showConfirm === 'function'){
          const v = await showConfirm(t.name + ' resists ' + who.name + '’s Mighty Impel: a Strength save, DC ' + dc + '.', { title: a.name, confirmLabel: 'Roll it', input: { label: 'Their save total (blank: roll it here)', min: -5, max: 40 } });
          if (v === false) return;
          if (typeof v === 'number'){ total = v; passed = v >= dc; detail = 'theirs'; }
        }
        if (passed == null){ const r = C.rollSave(t, 'str', dc, {}); total = r.total; detail = r.detail; passed = r.passed; }
        line = `${esc(t.name)}’s STR save <strong>${total == null ? '—' : total}</strong>${detail ? ` <span class="dim">(${esc(detail)})</span>` : ''} vs DC ${dc} — `;
        moved = !passed;
      }
      this._snapshot(`${who.name} · ${a.name} → ${t.name}`);
      this._spend(who, 'bonusUsed');
      const txt = `<strong>${esc(who.name)}</strong> — ${esc(a.name)}: ${line}${moved ? '<strong>' + esc(t.name) + '</strong> is thrown — move its token to a space within 30 ft of ' + esc(who.name) + ' (it falls prone if nothing holds it up)' : 'it stays put'}.`;
      this._setResult(txt, true); this._log.unshift(txt);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    // And a feat's Bonus Action that is one of them (Arcane Infiltrator's and
    // Boon of Looming Shadows' Dodge, Boon of Speed's Disengage, Vampire's
    // Plaything's Dash or Disengage): only the Bonus Action and the use were
    // spent, and nobody was dodging.
    const stdTxt = /^Bonus Action$/i.test(String(a.action || '')) && who.isPC
      ? (/\btake the ((?:Dash|Disengage|Dodge|Hide)(?: action)?(?:,? (?:or|and) the (?:Dash|Disengage|Dodge|Hide))?) action as a Bonus Action\b/i.exec(String(a.desc || ''))
        || /\bAs a Bonus Action, you can take the ((?:Dash|Disengage|Dodge|Hide)) action\b/i.exec(String(a.desc || ''))
        || /\btake a Bonus Action to take the ((?:Dash|Disengage|Dodge|Hide) action(?: or the (?:Dash|Disengage|Dodge|Hide))?) action\b/i.exec(String(a.desc || ''))) : null;
    const stdOpts = /^(Cunning Action|Nimble Escape)$/i.test(a.name)
      ? ['Dash', 'Disengage', 'Hide'].filter(n => new RegExp('\\b' + n + '\\b').test(String(a.desc || '')) || (/^Cunning Action$/i.test(a.name) && !a.desc))
      : stdTxt ? ['Dash', 'Disengage', 'Dodge', 'Hide'].filter(n => new RegExp('\\b' + n + '\\b').test(stdTxt[1])) : [];
    if (stdOpts.length && typed !== 'applied'){
      let pick = typeof typed === 'string' && stdOpts.includes(typed) ? typed : null;
      if (!pick && stdOpts.length > 1 && typeof showModal === 'function'){
        const r = await showModal(a.name, [{ id: 'what', label: 'Take which, as the Bonus Action?', type: 'select', value: stdOpts[0], options: stdOpts.map(n => ({ value: n, label: n })) }], 'Take it');
        if (!r) return;
        pick = stdOpts.includes(r.what) ? r.what : null;
      }
      if (!pick) pick = stdOpts[0];
      if (who.bonusUsed){ this._setResult(`<span class="dim">${esc(who.name)} has already used its Bonus Action this turn.</span>`, true); this._render(); return; }
      const had = !!who.bonusUsed;
      this._forceBonus = true;
      try { await this._takeStandardAction(pick, who); } finally { this._forceBonus = false; }
      // (its use, when it has them: taken, it's spent)
      const live = state.combatants.find(x => x.id === who.id) || who;
      if (a.pool && !had && live.bonusUsed){ a.pool.current = Math.max(0, (+a.pool.current || 0) - (a.amount || 1)); save(); panelDefs.party?._render?.(); this._render(); }
      return;
    }
    // Wild Shape: the party card's form picker, as the sheet's button opens.
    // The form taken spends the use (party.js _applyWildShape) and then the
    // Bonus Action; closed without one, nothing is. Only the use and the
    // action were spent here before — and the druid stayed a druid.
    const PW = panelDefs.party, wsRec = /^Wild Shape$/i.test(a.name) && who.isPC ? this._partyOf(who) : null;
    if (wsRec && PW && typeof PW._editWildShape === 'function' && state.party.indexOf(wsRec) >= 0){
      PW._editWildShape(state.party.indexOf(wsRec), d => {
        const flag = this._actFlag(a);
        if (flag) who[flag] = true;
        const left = this._pool(who, 'Wild Shape');
        this._log.unshift(`<strong>${esc(who.name)}</strong> — Wild Shape: ${esc(d && d.name || 'a beast')}${left ? ' · Wild Shape ' + left.current + '/' + left.max : ''}`);
        this._setResult(`<strong>${esc(who.name)}</strong> takes the shape of <strong>${esc(d && d.name || 'a beast')}</strong>.`, true);
        save(); panelDefs.combat?._render?.(); this._render();
      });
      return;
    }
    // The combatant may carry a different id from its party record (added to
    // the fight by hand), so give from the party member it stands for.
    const bardRec =(a.name === 'Bardic Inspiration' && who.isPC) ? this._partyOf(who) : null;
    if (bardRec && typeof sktAskBardic === 'function'){
      sktAskBardic({ from: bardRec.id, after: () => this._render() });
      return;
    }
    // An area the creatures in it save against (a dragonborn's Breath
    // Weapon): the area-save dialog, filled in. Its use and the action are
    // spent when the damage is applied — cancelled, nothing is.
    const ar = /makes a DC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw, taking (\d*d\d+)(?: ([a-z]+))? damage on a failure, half as much on a success/i.exec(String(a.desc || ''));
    const C0 = panelDefs.combat;
    if (ar && typed !== 'applied' && C0 && typeof C0.openAreaSave === 'function'){
      C0.openAreaSave({ name: who.name + ' · ' + a.name, ab: ar[2].slice(0, 3).toUpperCase(), dc: +ar[1],
        parts: [{ dice: ar[3], type: String(ar[4] || '').toLowerCase() }], half: true, exclude: who.id,
        targets: this._armed && this._armed !== who.id ? [this._armed] : [], src: { id: who.id, name: who.name },
        onApplied: () => this._useActivation(id, idx, 'applied') });
      return;
    }
    // Celestial Revelation: which form — on, as its switch (its use and the
    // Bonus Action). Only the Necrotic Shroud makes anyone save; the save in
    // its text opened that dialog whichever form was meant.
    if (who.isPC && /^Celestial Revelation$/i.test(a.name) && typed !== 'applied'){
      const p = this._partyOf(who); if (!p) return;
      const forms = ['Heavenly Wings', 'Inner Radiance', 'Necrotic Shroud'];
      let form = typeof typed === 'string' && forms.includes(typed) ? typed : forms[0];
      if (typeof typed !== 'string' && typeof showModal === 'function'){
        const r = await showModal(a.name, [{ id: 'f', label: 'Which form?', type: 'select', value: forms[0], options: forms.map(f => ({ value: f, label: f })) }], 'Transform');
        if (!r) return;
        if (forms.includes(r.f)) form = r.f;
      }
      const sv = form === 'Necrotic Shroud' ? this._actSave(who, a) : null;
      p.active = Object.assign({}, p.active, { 'Celestial Revelation:opt': form });
      await this._useActivation(id, idx, 'applied');
      const C1 = panelDefs.combat;
      if (sv && C1 && typeof C1.openAreaSave === 'function')
        C1.openAreaSave(Object.assign(sv, { name: who.name + ' · Necrotic Shroud', exclude: who.id, targets: [], src: { id: who.id, name: who.name }, onApplied: () => {} }));
      return;
    }
    // A feature whose targets save: the area-save dialog, filled in from its
    // text. Its use and its action are spent when that is applied, as a
    // breath weapon's are; cancelled, nothing is.
    const fsv = typed !== 'applied' && C0 && typeof C0.openAreaSave === 'function' ? this._actSave(who, a) : null;
    if (fsv){
      C0.openAreaSave(Object.assign(fsv, { name: who.name + ' · ' + a.name, exclude: who.id,
        targets: fsv.turn ? this._turnTargets(who) : this._armed && this._armed !== who.id ? [this._armed] : [], src: { id: who.id, name: who.name },
        onApplied: () => this._useActivation(id, idx, 'applied') }));
      return;
    }
    // Steady Aim: "if you haven't moved during this turn" — advantage on the
    // next attack this turn, and Speed 0 until the turn ends.
    if (a.name === 'Steady Aim' && typed !== 'applied'){
      const mi = this._moveNow(who);
      if (mi && mi.moved > 0){ this._setResult(`<span class="dim">${esc(who.name)} can't — it has moved this turn (${mi.moved} ft).</span>`, true); this._render(); return; }
    }
    // Second Wind: "regain 1d10 + your fighter level hit points" — the
    // player's roll, typed in, or rolled here; the heal is applied. Uncanny
    // Metabolism: "When you roll initiative, regain all Focus Points and d8 +
    // 6 hit points" — the pool filled too.
    const sw0 = /^(?:When you [^,]+, )?regain (?:all ([^,]+?) and )?(\d*d\d+) \+ (\d+) hit points\.?$/i.exec(String(a.desc || ''));
    const sw = sw0 && [sw0[0], sw0[2].replace(/^d/, '1d'), sw0[3]];
    const refill = sw0 && sw0[1] ? this._pool(who, sw0[1].trim()) : null;
    let heal = null;
    // What a heal spends, once the snapshot is taken (an undo gives it back):
    // a Hit Die, a spell slot. And temporary hit points it gives beside.
    const afterSnap = []; let healTemp = null;
    if (sw){
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + sw[1] + ' + ' + sw[2] + ' hit points.', { title: a.name, confirmLabel: 'Heal',
          input: { label: 'Their ' + sw[1] + ' roll (blank: roll it here)', min: 1, max: 100 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: sw[1] + ' ' + n + ' (theirs)' } : (typeof sktRollDice === 'function' ? sktRollDice(sw[1]) : { total: this._d(+sw[1].split('d')[1] || 10), detail: '' });
      heal = { amt: r.total + (+sw[2] || 0), detail: (r.detail || (sw[1] + ' ' + r.total)) + ' + ' + sw[2], tgt: who };
      if (refill){ refill.current = refill.max; heal.refill = refill.name; }
    }
    // Hand of Healing (a Warrior of Mercy): the creature picked on the right,
    // or the monk — its Martial Arts die + Wisdom modifier. Physician's Touch
    // also ends one of blinded, deafened, paralyzed, poisoned or stunned.
    if (/^Hand of Healing$/i.test(a.name)){
      const p = this._partyOf(who), sh = (p && p.sheet) || {};
      const ma = (sh.activations || []).find(x => /^Unarmed Strike \(Martial Arts\)/.test(x.name));
      const lvl = ((sh.classLevels || []).find(x => x.cls === 'monk') || {}).level || (p && p.level) || 1;
      const die = ((ma && /^\d*d\d+/.exec(String(ma.dice || ''))) || [])[0]
        || (this._edOf(who) === '2014' ? ['1d4', '1d6', '1d8', '1d10'] : ['1d6', '1d8', '1d10', '1d12'])[lvl >= 17 ? 3 : lvl >= 11 ? 2 : lvl >= 5 ? 1 : 0];
      const wis = Math.floor((((p && p.abilities) || {}).wis || 10) / 2) - 5;
      const tgt = this._order().find(x => x.id === this._armed && !x.dead) || who;
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ' on ' + tgt.name + ': ' + die + (wis ? (wis > 0 ? ' + ' : ' − ') + Math.abs(wis) : '') + ' hit points.', { title: a.name, confirmLabel: 'Heal',
          input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
      heal = { amt: Math.max(0, r.total + wis), detail: (r.detail || die + ' ' + r.total) + (wis ? (wis > 0 ? ' + ' : ' − ') + Math.abs(wis) : ''), tgt,
        cure: (sh.featureList || []).some(f => f && /^Physician.s Touch$/.test(f.name) && !f.info) };
    }
    // A pool spent on healing, as much of it as is wanted: Lay on Hands (hit
    // points from the pool — and 5 more to end Poisoned), Healing Light (d6s
    // from the pool, no more than the Charisma modifier), Warrior of the Gods
    // (the pool's d12s, on the barbarian). And Wholeness of Body: the Martial
    // Arts die + Wisdom (2014: three times the monk level), on the monk. Each
    // spent its use and healed nobody. The creature picked on the right, or
    // the one using it.
    let cost = a.amount || 1;
    const ph = who.isPC && a.pool ? /^(Lay on Hands|Healing Light|Warrior of the Gods|Balm of the Summer Court)$/i.exec(a.name) : null;
    const wob = who.isPC && /^Wholeness of Body$/i.test(a.name);
    if (ph || wob){
      const p = this._partyOf(who), sh = (p && p.sheet) || {}, AB = (p && p.abilities) || {};
      const mod = k => Math.floor(((+AB[k] || 10) - 10) / 2);
      const self = /^Warrior of the Gods$/i.test(a.name) || wob;
      const tgt = self ? who : (this._order().find(x => x.id === this._armed && !x.dead) || who);
      const cb = state.combatants.find(x => x.id === tgt.id) || tgt;
      const missing = Math.max(0, (+cb.hpMax || 0) - (+cb.hp || 0));
      const on = tgt.id === who.id ? '' : ' on ' + tgt.name;
      if (ph && /^Lay on Hands$/i.test(a.name)){
        const left = a.pool.current, poisoned = (cb.conditions || []).some(x => /^poisoned$/i.test(String(x)));
        let n = typeof typed === 'number' ? typed : null, cure = false;
        if (n == null && typeof showModal === 'function'){
          const f = [{ id: 'n', label: 'Hit points to restore' + on + ' (' + left + ' in the pool)', type: 'number', value: Math.min(left, missing || left), min: 0, max: left }];
          if (poisoned) f.push({ id: 'cure', type: 'checkbox', label: 'End the Poisoned condition too (5 more points)', value: left >= 5 });
          const r = await showModal(a.name, f, 'Heal');
          if (!r) return;
          n = Math.max(0, Math.floor(+r.n || 0)); cure = !!r.cure;
        }
        if (n == null) n = Math.min(left, missing || left);
        cost = n + (cure ? 5 : 0);
        if (!cost){ this._setResult(`<span class="dim">${esc(who.name)} restores nothing.</span>`, true); this._render(); return; }
        if (cost > left){ this._setResult(`<span class="dim">${esc(who.name)} has only ${left} in the Lay on Hands pool.</span>`, true); this._render(); return; }
        heal = { amt: n, detail: cost + ' from the pool' + (cure ? ', 5 of them for the poison' : ''), tgt, curePoison: cure };
      } else if (ph){
        const die = String(a.pool.die || (/^Healing Light$/i.test(a.name) ? 'd6' : 'd12')).replace(/^\d*/, '');
        // (Balm of the Summer Court: "a number of those dice equal to half your
        // druid level or less", and 1 temporary hit point for each die spent)
        const balm = /^Balm of the Summer Court$/i.test(a.name);
        const dLvl = balm ? (((sh.classLevels || []).find(x => x && x.cls === 'druid') || {}).level || (p && p.level) || 1) : 0;
        const most = /^Healing Light$/i.test(a.name) ? Math.min(a.pool.current, Math.max(1, mod('cha'))) : balm ? Math.min(a.pool.current, Math.max(1, Math.floor(dLvl / 2))) : a.pool.current;
        const avg = (+die.slice(1) + 1) / 2;
        let n = Math.min(most, Math.max(1, Math.ceil(missing / avg))), roll = typeof typed === 'number' ? typed : null;
        if (roll == null && typeof showModal === 'function'){
          const r = await showModal(a.name, [
            { id: 'n', label: 'How many ' + die + 's' + on + ' (up to ' + most + ')', type: 'number', value: n, min: 1, max: most },
            { id: 'roll', label: 'Their roll, all the dice together (blank: roll it here)', type: 'number', min: 0 }], 'Heal');
          if (!r) return;
          n = Math.max(1, Math.min(most, Math.floor(+r.n || 1)));
          if (+r.roll > 0) roll = +r.roll;
        }
        cost = n;
        const r = roll != null ? { total: roll, detail: n + die + ' ' + roll + ' (theirs)' } : sktRollDice(n + die);
        heal = { amt: r.total, detail: r.detail || (n + die + ' ' + r.total), tgt };
        if (balm) healTemp = { tgt, n, detail: '1 for each die spent' };
      } else if (this._edOf(who) === '2014'){
        const lvl = ((sh.classLevels || []).find(x => x.cls === 'monk') || {}).level || (p && p.level) || 1;
        heal = { amt: 3 * lvl, detail: '3 × monk level ' + lvl, tgt };
      } else {
        const ma = (sh.activations || []).find(x => /^Unarmed Strike \(Martial Arts\)/.test(x.name));
        const lvl = ((sh.classLevels || []).find(x => x.cls === 'monk') || {}).level || (p && p.level) || 1;
        const die = ((ma && /^\d*d\d+/.exec(String(ma.dice || ''))) || [])[0] || ['1d6', '1d8', '1d10', '1d12'][lvl >= 17 ? 3 : lvl >= 11 ? 2 : lvl >= 5 ? 1 : 0];
        const wis = mod('wis');
        let n = typeof typed === 'number' ? typed : null;
        if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
          const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + (wis ? (wis > 0 ? ' + ' : ' − ') + Math.abs(wis) : '') + ' hit points.', { title: a.name, confirmLabel: 'Heal',
            input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 12 } });
          if (v === false) return;
          if (typeof v === 'number') n = v;
        }
        const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
        heal = { amt: Math.max(1, r.total + wis), detail: (r.detail || die + ' ' + r.total) + (wis ? (wis > 0 ? ' + ' : ' − ') + Math.abs(wis) : ''), tgt };
      }
    }
    // Combat Wild Shape (2014 Circle of the Moon): "while you are transformed
    // by Wild Shape, you can use a bonus action to expend one spell slot to
    // regain 1d8 hit points per level of the spell slot expended" — the
    // beast's hit points take it. It spent the Bonus Action and healed nothing.
    const cws = !heal && who.isPC && /\bexpend one spell slot to regain 1d8 hit points per level of the spell slot expended\b/i.test(String(a.desc || ''));
    if (cws){
      const p = this._partyOf(who), sl = (p && p.sheet && p.sheet.spellSlots) || {};
      if (!(p && p.wildshape && p.wildshape.name)){ this._setResult(`<span class="dim">${esc(who.name)} can't — only while in a Wild Shape form.</span>`, true); this._render(); return; }
      const lv = Object.keys(sl).map(Number).filter(l => l >= 1 && (+sl[l].total || 0) - (+sl[l].expended || 0) > 0).sort((x, y) => x - y);
      if (!lv.length){ this._setResult(`<span class="dim">${esc(who.name)} can't — no spell slot left to spend.</span>`, true); this._render(); return; }
      let L = lv[lv.length - 1], roll = typeof typed === 'number' ? typed : null;
      if (roll == null && typed !== 'roll' && typeof showModal === 'function'){
        const r = await showModal(a.name, [
          { id: 'l', label: 'Spend which spell slot?', type: 'select', value: String(L), options: lv.map(l => ({ value: String(l), label: 'Level ' + l + ' → ' + l + 'd8 hit points' })) },
          { id: 'roll', label: 'Their roll, all the d8s together (blank: roll it here)', type: 'number', min: 0 }], 'Heal');
        if (!r) return;
        if (lv.includes(+r.l)) L = +r.l;
        if (+r.roll > 0) roll = +r.roll;
      }
      const r = roll != null ? { total: roll, detail: L + 'd8 ' + roll + ' (theirs)' } : sktRollDice(L + 'd8');
      afterSnap.push(() => { const s = sl[L]; if (s) s.expended = (+s.expended || 0) + 1; });
      heal = { amt: r.total, detail: (r.detail || L + 'd8 ' + r.total) + ', a level ' + L + ' spell slot spent', tgt: who, beast: p.wildshape };
    }
    // A heal on oneself the text spells out: "regain hit points equal to 1d8
    // + your warlock level" (Indestructible Life), "equal to half your hit
    // point maximum" when under half (Unearthly Recovery). They spent the
    // use and the Bonus Action and healed nothing.
    const sd = !heal && who.isPC ? /regain (?:a number of )?hit points equal to (\d*d\d+) (?:\+|plus) your (\w+) level/i.exec(String(a.desc || '')) : null;
    const half = !heal && !sd && who.isPC && /regain a number of hit points equal to half your hit point maximum/i.test(String(a.desc || ''));
    if (sd || half){
      const p = this._partyOf(who), sh = (p && p.sheet) || {}, cb = state.combatants.find(x => x.id === who.id) || who;
      if (half){
        if ((+cb.hp || 0) >= (+cb.hpMax || 0) / 2){ this._setResult(`<span class="dim">${esc(who.name)} can't — only with fewer than half its hit points left.</span>`, true); this._render(); return; }
        heal = { amt: Math.floor((+cb.hpMax || 0) / 2), detail: 'half of ' + (+cb.hpMax || 0), tgt: who };
      } else {
        const lvl = ((sh.classLevels || []).find(x => x && x.cls === sd[2].toLowerCase()) || {}).level || (p && p.level) || 1;
        const die = sd[1].replace(/^d/, '1d');
        let n = typeof typed === 'number' ? typed : null;
        if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
          const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + ' + ' + lvl + ' hit points.', { title: a.name, confirmLabel: 'Heal',
            input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
          if (v === false) return;
          if (typeof v === 'number') n = v;
        }
        const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
        heal = { amt: r.total + lvl, detail: (r.detail || die + ' ' + r.total) + ' + ' + lvl, tgt: who };
      }
    }
    // A heal from a touch, on the creature picked on the right (or the one
    // using it): Healing Hands (an aasimar's d4s, as many as its proficiency
    // bonus), the Healer feat (2014: 1d6 + 4 + the creature's Hit Dice; 2024's
    // Battle Medic: a Hit Die the creature spends, rolled, + the healer's
    // proficiency bonus). They spent the use and healed nobody.
    if (!heal && !sd && !half && who.isPC){
      const p = this._partyOf(who), sh = (p && p.sheet) || {}, fl = sh.featureList || [];
      const f = fl.find(x => x && x.name === a.name) || fl.find(x => x && x.name === a.feature);
      const ft = (String((f && f.text) || '') + ' ' + String(a.desc || '')).replace(/\s+/g, ' ');
      const hh = /\broll a number of d(\d+)s equal to your proficiency bonus\. The creature regains a number of hit points equal to the total rolled\b/i.exec(ft);
      const h14 = /\brestore 1d6 \+ 4 hit points to it, plus additional hit points equal to the creature's maximum number of Hit Dice\b/i.test(ft);
      const h24 = /\bThat creature can expend one of its Hit Point Dice, and you then roll that die\. The creature regains a number of Hit Points equal to the roll plus your Proficiency Bonus\b/i.test(ft);
      if (hh || h14 || h24){
        const tgt = this._order().find(x => x.id === this._armed && !x.dead) || who;
        const tp = tgt.isPC ? this._partyOf(tgt) : null, pb = +sh.profBonus || 2;
        let die, plus = 0, det = '', spendHd = null;
        if (hh) die = pb + 'd' + hh[1];
        else if (h14){ const hdMax = tp ? (+((tp.hitDice || {}).max) || +tp.level || 1) : 0; die = '1d6'; plus = 4 + hdMax; det = ' + 4 + ' + hdMax + ' (its Hit Dice)'; }
        else {
          const pools = tp && typeof sktHdPools === 'function' ? sktHdPools(tp).filter(x => x.current > 0) : [];
          if (!pools.length){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(tgt.name)} has no Hit Point Dice to spend.</span>`, true); this._render(); return; }
          die = '1' + String(pools[0].die).replace(/^1?d/, 'd'); plus = pb; det = ' + ' + pb + ' (proficiency), a Hit Die of ' + tgt.name + '’s spent'; spendHd = pools[0].die;
        }
        let n = typeof typed === 'number' ? typed : null;
        if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
          const v = await showConfirm(who.name + ' uses ' + a.name + (tgt.id === who.id ? '' : ' on ' + tgt.name) + ': ' + die + (plus ? ' + ' + plus : '') + ' hit points.', { title: a.name, confirmLabel: 'Heal',
            input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
          if (v === false) return;
          if (typeof v === 'number') n = v;
        }
        const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
        if (spendHd) afterSnap.push(() => { const pools = sktHdPools(tp), x = pools.find(q => q.die === spendHd && q.current > 0); if (x){ x.current -= 1; sktHdSetPools(tp, pools); } });
        heal = { amt: r.total + plus, detail: (r.detail || die + ' ' + r.total) + det, tgt };
      }
    }
    // A heal for several, from a feature: Fortifying Soul ("a number of
    // creatures equal to your Wisdom modifier… regains 1d10 plus your Ranger
    // level"), Group Recovery, Turn the Tide ("each creature of your
    // choice"). One roll, then a heal to give each creature picked, as a
    // Mass Healing Word's is. They spent the use and healed nobody.
    let group = null;
    const gt = String(a.desc || '');
    const gm = !heal && who.isPC && a.dice && /\bregains? (?:a number of )?hit points equal to (\d*d\d+) (?:\+|plus) your (\w+) (level|modifier)/i.exec(gt);
    if (gm && /\b(?:a number of (?:creatures|allies)|each (?:creature|of those allies)|creatures of your choice|allies within)\b/i.test(gt)){
      const p = this._partyOf(who), sh = (p && p.sheet) || {}, AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
      const mod = k => Math.floor((((p && p.abilities) || {})[k] || 10) / 2) - 5;
      const plus = gm[3].toLowerCase() === 'level' ? (((sh.classLevels || []).find(x => x && x.cls === gm[2].toLowerCase()) || {}).level || (p && p.level) || 1)
        : AB[gm[2].toLowerCase()] ? Math.max(1, mod(AB[gm[2].toLowerCase()])) : 0;
      const cm = /(?:a number of (?:creatures|allies)[^.]*?|up to a number of allies) equal to your (\w+) modifier/i.exec(gt);
      const many = cm && AB[cm[1].toLowerCase()] ? Math.max(1, mod(AB[cm[1].toLowerCase()])) : 20;
      const die = gm[1].replace(/^d/, '1d');
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + ' + ' + plus + ' hit points, to each creature picked' + (many < 20 ? ' (up to ' + many + ')' : '') + '.', { title: a.name, confirmLabel: 'Roll it',
          input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
      group = { p, total: r.total + plus, many, text: (r.detail || die + ' ' + r.total) + ' + ' + plus };
    }
    // Land's Aid: "One creature of your choice in that area regains 2d6 Hit
    // Points" — once the save is applied, the heal to give, as the group
    // heals above are (one pick). The thorns hurt; the flowers healed nobody.
    if (!group && !heal && who.isPC && typed === 'applied'){
      const p = this._partyOf(who), fl = ((p && p.sheet) || {}).featureList || [];
      const f = fl.find(x => x && x.name === a.name) || fl.find(x => x && x.name === a.feature);
      const lm = /\bOne creature of your choice in (?:that|the) area regains (\d*d\d+) Hit Points\b/i.exec(String((f && f.text) || a.desc || ''));
      if (lm && p){
        const die = lm[1].replace(/^d/, '1d');
        let n = null;
        if (typeof showConfirm === 'function'){
          const v = await showConfirm(who.name + ' — ' + a.name + ': ' + die + ' hit points to one creature in the area.', { title: a.name, confirmLabel: 'Roll it',
            input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
          if (typeof v === 'number') n = v;
        }
        const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
        group = { p, total: r.total, many: 1, text: r.detail || die + ' ' + r.total };
      }
    }
    // Mantle of Inspiration: a Bardic Inspiration die rolled, and twice the
    // roll in temporary hit points to each of up to Charisma-modifier others.
    // It spent the use and gave none.
    if (!group && who.isPC && /^Mantle of Inspiration$/i.test(a.name)){
      const p = this._partyOf(who);
      const die = (typeof sktBardicDie === 'function' && p ? String(sktBardicDie(p)) : 'd6').replace(/^1?d/, '1d');
      const cha = Math.floor((((p && p.abilities) || {}).cha || 10) / 2) - 5;
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': a ' + die + ', twice the roll in temporary hit points to each of up to ' + Math.max(1, cha) + '.', { title: a.name, confirmLabel: 'Roll it',
          input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 12 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
      group = { p, total: 2 * r.total, many: Math.max(1, cha), text: '2 × ' + (r.detail || die + ' ' + r.total), temp: true };
    }
    // Temporary hit points the feature gives the one using it: Patient
    // Defense at 10th level ("two rolls of your Martial Arts die"), Tireless
    // ("1d8 + 3"), Form of Dread ("1d10 + your warlock level"), Symbiotic
    // Entity ("4 … for each level"), Fighting Spirit (5, 10 at fighter level
    // 10, 15 at 15). Only the use and the action were spent. They don't
    // stack: the higher stays.
    let temp = null;
    const tt = String(a.desc || '');
    if (who.isPC && !heal && !group && /temporary hit points/i.test(tt) && /\b(?:you (?:also |can )?gain|and gain|^gain)\b[^.]*temporary hit points/i.test(tt)){
      const p = this._partyOf(who), sh = (p && p.sheet) || {}, AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
      const mod = k => Math.floor((((p && p.abilities) || {})[k] || 10) / 2) - 5;
      const lvlOf = n => (((sh.classLevels || []).find(x => x && x.cls === String(n || '').toLowerCase()) || {}).level) || (p && p.level) || 1;
      const NUM = { two: 2, three: 3, four: 4, five: 5 };
      let die = '', plus = 0, flat = null, m;
      if (/two rolls of your Martial Arts die/i.test(tt)){
        const ma = (sh.activations || []).find(x => /^Unarmed Strike \(Martial Arts\)/.test(x.name));
        const L = lvlOf('monk');
        die = '2' + (((ma && /d\d+/.exec(String(ma.dice || ''))) || [])[0] || ['d6', 'd8', 'd10', 'd12'][L >= 17 ? 3 : L >= 11 ? 2 : L >= 5 ? 1 : 0]);
      } else if ((m = /gain (\d*d\d+) \+ (\d+) temporary hit points/i.exec(tt))){ die = m[1]; plus = +m[2]; }
      else if ((m = /temporary hit points equal to (\d*d\d+) (?:\+|plus) your (\w+) (level|modifier)/i.exec(tt))){
        die = m[1]; plus = m[3].toLowerCase() === 'level' ? lvlOf(m[2]) : AB[m[2].toLowerCase()] ? mod(AB[m[2].toLowerCase()]) : 0;
      } else if ((m = /(\d+|two|three|four|five) temporary hit points for each level you have in this class/i.exec(tt))){
        const f = (sh.featureList || []).find(x => x && (x.name === a.name || x.name === a.feature));
        flat = (NUM[String(m[1]).toLowerCase()] || +m[1]) * lvlOf((f && f.cls) || ((sh.classLevels || [])[0] || {}).cls);
      } else if (/^Fighting Spirit$/i.test(a.name)){ const L = lvlOf('fighter'); flat = L >= 15 ? 15 : L >= 10 ? 10 : 5; }
      else if ((m = /gain (\d+) temporary hit points/i.exec(tt))) flat = +m[1];
      if (die){
        die = die.replace(/^d/, '1d');
        let n = typeof typed === 'number' ? typed : null;
        if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
          const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + (plus ? ' + ' + plus : '') + ' temporary hit points.', { title: a.name, confirmLabel: 'Roll it',
            input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 100 } });
          if (v === false) return;
          if (typeof v === 'number') n = v;
        }
        const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
        temp = { p, n: Math.max(0, r.total + plus), detail: (r.detail || die + ' ' + r.total) + (plus ? ' + ' + plus : '') };
      } else if (flat != null) temp = { p, n: flat, detail: '' };
    }
    // A feature that casts one of a list for its use (Natural Recovery: a
    // Circle spell without a slot): which one, then its concentration, its
    // saves and its casting time. It spent the use and cast nothing.
    let pickSpell = null, pickSp = null;
    if (who.isPC && !a.castSpell && Array.isArray(a.castSpells) && a.castSpells.length && typed !== 'applied'){
      const opts = a.castSpells;
      let v = opts.includes(typed) ? typed : null;
      if (!v && typeof showModal === 'function'){
        const r = await showModal(a.name, [{ id: 's', label: 'The spell', type: 'select', value: opts[0], options: opts.map(t => ({ value: t, label: t })) }], 'Cast');
        if (!r) return;
        if (opts.includes(r.s)) v = r.s;
      }
      if (!v) return;
      for (const ed of [this._edOf(who), '2024', '2014']){
        const R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[ed];
        pickSp = R && typeof sktRulesSpell === 'function' ? sktRulesSpell(R, v) : null;
        if (pickSp) break;
      }
      const unit = String(((([].concat((pickSp || {}).time || []))[0]) || {}).unit || 'action');
      const slot = /bonus/i.test(unit) ? 'bonusUsed' : /action/i.test(unit) ? 'actionUsed' : null;
      if (slot && who[slot] && sktRuleOn('economy')){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${slot === 'bonusUsed' ? 'the Bonus Action' : 'the action'} is spent.</span>`, true); this._render(); return; }
      pickSpell = { name: v, slot };
    }
    // Elemental Cleaver's Bonus Action: "While raging and holding the infused
    // weapon, you can use a bonus action to change the infused weapon's current
    // damage type" — the type picked, for the Bonus Action. It spent the Bonus
    // Action raging or not, and the weapon kept its type.
    let cleave = null;
    if (who.isPC && /\bchange the infused weapon's current damage type\b/i.test(String(a.desc || ''))){
      const p = this._partyOf(who);
      if (!p || !p.rage){ this._setResult(`<span class="dim">${esc(who.name)} can't — only while raging.</span>`, true); this._render(); return; }
      const cur = (p.active || {})['Elemental Cleaver'] || '', opts = ['acid', 'cold', 'fire', 'lightning', 'thunder'].filter(t => t !== cur);
      let v = opts.includes(typed) ? typed : null;
      if (!v && typeof showModal === 'function'){
        const r = await showModal(a.name, [{ id: 't', label: 'The infused weapon’s damage type' + (cur ? ' (now ' + cur + ')' : ''), type: 'select', value: opts[0], options: opts.map(t => ({ value: t, label: t })) }], 'Change');
        if (!r) return;
        if (opts.includes(r.t)) v = r.t;
      }
      if (!v) return;
      cleave = { id: p.id, v };
    }
    // Psychic Whispers (Soulknife): "roll one Psionic Energy Die. For a number
    // of hours equal to the number rolled, the chosen creatures can speak
    // telepathically with you" — the die rolled (or theirs), and how long.
    // It said only that it was used.
    let whisper = null;
    if (who.isPC && (/\broll one Psionic Energy Die\. For a number of hours equal to the number rolled\b/i.test(String(a.desc || '')) || /^Psychic Whispers$/i.test(String(a.feature || a.name || '')))){
      const p = this._partyOf(who), pool = this._pool(who, 'Psionic Energy');
      const fl = ((p && p.sheet) || {}).featureList || [], wf = fl.find(x => x && x.name === a.name) || fl.find(x => x && x.name === a.feature);
      // Its own use, then a die (sktActCost), when the sheet counts it; an
      // older sheet without that, as it says.
      var whisperCosts = !!p && !a.res && /\bAll other times you use the power, you expend the die\b/i.test(String((wf && wf.text) || '') + ' ' + String(a.desc || ''));
      if (whisperCosts && (p.freeUsed || {})[a.name] && !(pool && pool.current > 0)){ this._setResult(`<span class="dim">${esc(who.name)} can't — its free use is spent until a long rest, and no Psionic Energy die is left.</span>`, true); this._render(); return; }
      const die = '1' + String((pool && pool.die) || 'd6').replace(/^\d*/, '');
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + ' hours of telepathy.', { title: a.name, confirmLabel: 'Use',
          input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 12 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
      whisper = { n: r.total, detail: r.detail || die + ' ' + r.total, pb: +((p && p.sheet) || {}).profBonus || 2,
        cost: a.restored ? ' — a Psionic Energy die spent' : a.res ? ' — its free use until a long rest' : '' };
      // (2014: "The first time you use this power after each long rest, you
      // don't expend the Psionic Energy die. All other times you use the
      // power, you expend the die.")
      if (whisperCosts){
        const free = !(p.freeUsed || {})[a.name];
        afterSnap.push(() => {
          const q = (state.party || []).find(x => x && x.id === p.id) || p;
          if (free) q.freeUsed = Object.assign({}, q.freeUsed, { [a.name]: 1 });
          else { const pl = (q.resources || []).find(x => x.name === 'Psionic Energy'); if (pl) pl.current = Math.max(0, (+pl.current || 0) - 1); }
          panelDefs.party?._render?.();
        });
        whisper.cost = free ? ' — its free use until a long rest' : ' — a Psionic Energy die spent';
      }
    }
    // Psychic Teleportation (Soulknife): "expend one Psionic Energy Die and
    // roll it … up to a number of feet away equal to 10 times the number
    // rolled" — the die rolled (or theirs), and how far. It only spent the die.
    let tport = null;
    if (who.isPC && /\bup to a number of feet away equal to 10 times the number rolled\b/i.test(String(a.desc || ''))){
      const pool = this._pool(who, 'Psionic Energy'), die = '1' + String((pool && pool.die) || 'd6').replace(/^\d*/, '');
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' uses ' + a.name + ': ' + die + ' × 10 ft.', { title: a.name, confirmLabel: 'Teleport', input: { label: 'Their ' + die + ' roll (blank: roll it here)', min: 1, max: 12 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      const r = n != null ? { total: n, detail: die + ' ' + n + ' (theirs)' } : sktRollDice(die);
      tport = { ft: 10 * r.total, detail: r.detail || die + ' ' + r.total };
    }
    // Psychic Veil (Soulknife): "you gain the Invisible condition for 1 hour
    // or until you dismiss this effect" — on, for its hour. It only spent the use.
    const veil = who.isPC && /\byou gain the Invisible condition for 1 hour or until you dismiss this effect\b/i.test(String(a.desc || ''));
    // Speedy Recovery (2024 Durable): a Bonus Action that spends one Hit Point
    // Die and heals its roll. It spent the bonus action and nothing else —
    // no die gone, no hit points back.
    let speedy = null;
    // (and Light Bringer's: "expend one of your Hit Point Dice, roll the die,
    // and regain a number of Hit Points equal to the roll" — it healed nobody)
    if ((/^Speedy Recovery$/i.test(a.name) || /\bexpend one of your Hit Point Dice, roll the die, and regain a number of Hit Points equal to the roll\b/i.test(String(a.desc || ''))) && who.isPC){
      const p = this._partyOf(who), pools = p && typeof sktHdPools === 'function' ? sktHdPools(p).filter(x => x.current > 0) : [];
      if (!pools.length){ this._setResult(`<span class="dim">${esc(who.name)} has no Hit Point Dice left to spend.</span>`, true); this._render(); return; }
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' spends a ' + pools[0].die + ' Hit Point Die (Speedy Recovery) and regains what it rolls.', { title: a.name, confirmLabel: 'Heal',
          input: { label: 'The ' + pools[0].die + ' rolled (blank: roll it here)', min: 1, max: 12 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      speedy = { pi: state.party.indexOf(p), n, die: pools[0].die };
    }
    // Aberrant Surge (Aberrant Dragonmark): a Hit Point Die rolled when the
    // feat's spell is cast — even, that many temporary hit points; odd, that
    // much force damage to a creature within 30 feet (the caster, if none).
    let surge = null;
    if (/^Aberrant Surge$/i.test(a.name) && who.isPC){
      const p = this._partyOf(who), pools = p && typeof sktHdPools === 'function' ? sktHdPools(p).filter(x => x.current > 0) : [];
      if (!pools.length){ this._setResult(`<span class="dim">${esc(who.name)} has no Hit Point Dice left to spend.</span>`, true); this._render(); return; }
      let n = typeof typed === 'number' ? typed : null;
      if (n == null && typed !== 'roll' && typeof showConfirm === 'function'){
        const v = await showConfirm(who.name + ' spends a ' + pools[0].die + ' Hit Point Die (Aberrant Surge): an even roll gives that many temporary hit points; an odd one deals that much force damage to one creature within 30 feet (' + who.name + ', if none is).',
          { title: a.name, confirmLabel: 'Spend', input: { label: 'The ' + pools[0].die + ' rolled (blank: roll it here)', min: 1, max: 12 } });
        if (v === false) return;
        if (typeof v === 'number') n = v;
      }
      surge = { pi: state.party.indexOf(p), n, die: pools[0].die };
    }
    const flag = this._actFlag(a);
    // The snapshot before the use is spent: an undo gave back the action and
    // the hit points, and not the use — Second Wind's, a Focus Point, a Rage.
    this._snapshot(`${who.name} · ${a.name}`);
    afterSnap.forEach(f => f());
    let spent = '';
    if (a.pool){
      a.pool.current = Math.max(0, a.pool.current - cost);
      spent = ` · ${a.res} ${a.pool.current}/${a.pool.max}`;
      panelDefs.party?._render?.();
    }
    if (flag) who[flag] = true;
    // Rage: the party card's own switch, as the sheet's is — its damage and
    // its resistances read that. Only the use was spent here before, so a
    // raging barbarian hit for 8 where it was 10 and took a full 15.
    let raged = false, pounced = false;
    if (/^Rage$/i.test(a.name) && who.isPC){
      const P = panelDefs.party, rec = this._partyOf(who), pi = rec ? state.party.indexOf(rec) : -1;
      if (P && typeof P._setRage === 'function' && pi >= 0){ P._setRage(pi, true, { paid: true }); raged = true; }
      // Instinctive Pounce: "As part of the Bonus Action you take to enter
      // your Rage, you can move up to half your Speed." It was a note.
      if (raged && rec && (((rec.sheet || {}).featureList) || []).some(f => f && f.name === 'Instinctive Pounce' && !f.info) && typeof sktMoveKey === 'function'){
        const live = state.combatants.find(x => x.id === who.id) || who; live.pounce = sktMoveKey(); who.pounce = live.pounce; pounced = true;
      }
    }
    // Action Surge: one more action this turn (2024: not the Magic action).
    let extra = '';
    if (cleave){
      const p = (state.party || []).find(x => x && x.id === cleave.id);
      if (p){ p.active = Object.assign({}, p.active, { 'Elemental Cleaver': cleave.v }); extra += ' — the infused weapon now deals ' + esc(cleave.v) + ' damage'; }
    }
    if (tport) extra += ' — teleports to a space it can see up to <strong>' + tport.ft + ' ft</strong> away <span class="dim">(10 × ' + esc(tport.detail) + ')</span>';
    if (veil){
      const C2 = panelDefs.combat, vi = state.combatants.findIndex(x => x.id === who.id);
      if (C2 && vi >= 0 && typeof C2._setCondTimer === 'function'){ C2._setCondTimer(vi, 'Invisible', { kind: 'rounds', left: 600 }); extra += ' — invisible for an hour (until it deals damage or forces a save)'; }
    }
    if (whisper) extra += ' — up to ' + whisper.pb + ' creatures it can see can speak telepathically with it for <strong>' + whisper.n + '</strong> hour' + (whisper.n === 1 ? '' : 's') + ' (within 1 mile) <span class="dim">(' + esc(whisper.detail) + ')</span>' + whisper.cost;
    // Moonlight Step: "Advantage on the next attack roll you make before the
    // end of this turn"; Fighting Spirit: on every weapon attack this turn.
    // Only the use and the Bonus Action were spent.
    if (a.name === 'Moonlight Step' && typeof sktMoveKey === 'function'){
      who.aimed = { k: sktMoveKey() || '', used: false, label: 'Moonlight Step' };
      extra += ' — advantage on its next attack this turn';
    }
    // Zealous Presence: up to ten others on its side have advantage on attack
    // rolls and saving throws until the start of the barbarian's next turn.
    if (a.name === 'Zealous Presence'){
      const side = this._sideOf(who);
      const al = this._order().filter(x => x.id !== who.id && !x.dead && this._sideOf(x) === side).slice(0, 10);
      al.forEach(x => { const live = state.combatants.find(y => y.id === x.id); if (live) live.zealous = { by: who.id, name: who.name }; });
      extra += al.length ? ' — advantage on attack rolls and saving throws for ' + al.map(x => esc(x.name)).join(', ') + ' until the start of its next turn' : ' — no one else on its side to inspire';
    }
    // Feline Agility: "double your speed until the end of the turn" — its
    // Speed once more, the way a Dash adds it. Only its use was spent.
    if (a.name === 'Feline Agility'){
      who.dashes = (who.dashes || 0) + 1;
      extra += ' — its Speed doubled until the end of the turn';
    }
    if (a.name === 'Fighting Spirit'){
      who.fspirit = this._turnKey();
      extra += ' — advantage on its weapon attacks this turn';
    }
    if (a.name === 'Steady Aim' && typeof sktMoveKey === 'function'){
      who.aimed = { k: sktMoveKey() || '', used: false };
      extra = ' — advantage on its next attack this turn; its Speed is 0 until the turn ends';
    }
    // A feature that casts a spell (Hunter's Mark through Favored Enemy):
    // concentrating on it, as using it from the sheet does — so the mark's
    // extra die is offered after a hit.
    // A mark on one creature — Vow of Enmity's advantage against it, Hunter's
    // Mark's and Hex's extra die on it: the enemy picked on the right, when
    // there is one. (A spell cast from the sheet leaves none: its die is
    // offered on any hit, as before.)
    const mk = /^Vow of Enmity$/i.test(a.name) ? 'vow' : /^Slayer.s Prey$/i.test(a.name) ? 'slay' : /^Planar Warrior$/i.test(a.name) ? 'planar' : /^Hexblade.s Curse$/i.test(a.name) ? 'hexc' : /Hunter.s Mark/i.test(a.castSpell || a.name) ? 'hm' : /^Hex$/i.test(a.castSpell || '') ? 'hex' : null;
    const mt = mk && this._order().find(x => x.id === this._armed && x.id !== who.id && this._sideOf(x) !== this._sideOf(who));
    if (mk){
      who.marks = Object.assign({}, who.marks);
      if (mt){ who.marks[mk] = { tgt: mt.id, name: mt.name, round: state.combatRound || 1, turn: this._turnKey() }; extra += ' — on <strong>' + esc(mt.name) + '</strong>'; }
      else delete who.marks[mk];
    }
    // Kensei's Shot: this turn's ranged hits with a kensei weapon.
    if (who.isPC && /^Kensei.s Shot$/i.test(a.name)) who.marks = Object.assign({}, who.marks, { kshot: { turn: this._turnKey() } });
    const castName = a.castSpell || (pickSpell && pickSpell.name);
    if (castName){
      const p = this._partyOf(who);
      let conc = null, csp = null;
      for (const ed of [this._edOf(who), '2024', '2014']){
        const R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[ed];
        const sp = R && typeof sktRulesSpell === 'function' ? sktRulesSpell(R, castName) : null;
        if (sp){ csp = sp; conc = !!sp.concentration || [].concat(sp.duration || []).some(d => d && d.concentration); break; }
      }
      if (conc == null) conc = /^(Hunter.s Mark|Hex)$/i.test(castName);
      if (pickSpell) extra += ' — casts <strong>' + esc(castName) + '</strong> without a slot';
      // A summoning spell (Wild Companion's Find Familiar): its creature
      // offered into the fight, as a cast from the sheet offers it. The use
      // was spent and no familiar came.
      if (csp && p && typeof SKT_SUMMON_SPELL_RE !== 'undefined' && SKT_SUMMON_SPELL_RE.test(castName) && typeof csOfferSummon === 'function') csOfferSummon(p, csp, csp.level);
      if (p && conc){
        if (p.concentration && p.concentration !== castName) extra += ' — ' + esc(p.concentration) + ' ends';
        p.concentration = castName;
        extra += ' — concentrating on ' + esc(castName);
        panelDefs.party?._render?.();
      }
      if (pickSpell){
        if (pickSpell.slot) this._spend(who, pickSpell.slot);
        if (p) p.lastCast = Date.now();
        // its saves, offered as a cast from the sheet offers them
        const rq = p && csp && typeof csSaveRequest === 'function' ? csSaveRequest(p, csp, csp.level) || csWhoRequest(p, csp, csp.level) : null;
        if (rq) p.castReq = (p.castReq || []).slice(-2).concat([rq]);
        if (rq && (rq.who || rq.grow) && conc) p.concWho = castName;
      }
    }
    // A bonus action that is a standard one (Patient Defense: "Disengage and
    // Dodge."; Step of the Wind: "Disengage and Dash."): what those do here.
    // 2014's "Disengage or Dash" is the Dash, said so.
    const std = /^(?:Take the )?((?:Disengage|Dodge|Dash)(?: (?:and|or) (?:Disengage|Dodge|Dash))?)\b/.exec(String(a.desc || ''));
    if (std && /^(Patient Defense|Step of the Wind)$/.test(a.name)){
      const or = / or /.test(std[1]), did = [];
      const got = or ? ['Dash'] : std[1].split(' and ');
      if (got.includes('Dodge')){ who.dodging = true; did.push('dodging'); }
      if (got.includes('Disengage')){ who.disengaged = true; did.push('disengaged'); }
      if (got.includes('Dash')){ who.dashes = (who.dashes || 0) + 1; did.push('dashing'); }
      extra += ' — ' + did.join(' and ') + (or ? ' (or Disengage instead: the DM’s call)' : '');
    }
    if (a.name === 'Action Surge'){
      const had = !!who.actionUsed;
      who.actionUsed = false;
      extra = had ? ' — its Action is ready again' : ' — one more action this turn';
      if (this._edOf(who) !== '2014') extra += ' (not the Magic action)';
    }
    if (speedy && speedy.pi >= 0 && panelDefs.party && typeof panelDefs.party._rollHitDie === 'function'){
      const P = panelDefs.party, cb = state.combatants.find(x => x.id === who.id), before = (cb || who).hp || 0;
      const r = P._rollHitDie(speedy.pi, speedy.n, speedy.die, { noMod: true });
      if (r){ const now = (state.combatants.find(x => x.id === who.id) || who).hp || 0;
        extra = ' — spends a ' + esc(r.die) + ' Hit Point Die and regains <strong>' + Math.max(0, now - before) + '</strong> hit points <span class="dim">(' + esc(r.die) + ' ' + r.roll + (speedy.n != null ? ', theirs' : '') + ')</span>'; }
    }
    if (surge && surge.pi >= 0 && panelDefs.party && typeof panelDefs.party._rollHitDie === 'function'){
      const r = panelDefs.party._rollHitDie(surge.pi, surge.n, surge.die, { noHeal: true });
      if (r){
        const how = esc(r.die) + ' ' + r.roll + (surge.n != null ? ', theirs' : '');
        extra = ' — spends a ' + esc(r.die) + ' Hit Point Die';
        if (r.roll % 2 === 0) temp = { p: state.party[surge.pi], n: r.roll, detail: how + ', even' };
        else extra += ' and rolls ' + r.roll + ', odd: <strong>' + r.roll + '</strong> force damage to one creature within 30 feet (' + esc(who.name) + ', if none is) <span class="dim">(' + how + ')</span>';
      }
    }
    if (heal){
      const C = panelDefs.combat, tg = heal.tgt || who, i = state.combatants.findIndex(x => x.id === tg.id);
      const before = (state.combatants[i] || tg).hp || 0, bBefore = heal.beast ? (+heal.beast.hp || 0) : 0;
      if (C && i >= 0 && typeof C._applyHpDelta === 'function') C._applyHpDelta(i, heal.amt, null);
      let now = state.combatants[i] || tg;
      const got = heal.beast ? Math.max(0, (+heal.beast.hp || 0) - bBefore) : Math.max(0, (now.hp || 0) - before);
      extra = ' — ' + (tg.id === who.id ? '' : '<strong>' + esc(tg.name) + '</strong> ') + 'regains <strong>' + got + '</strong> hit points <span class="dim">(' + esc(heal.detail) + ')</span>'
        + (heal.refill ? ' and all its ' + esc(heal.refill) : '');
      if (heal.curePoison && C && i >= 0){
        const cond = ((state.combatants[i] || {}).conditions || []).find(x => /^poisoned$/i.test(String(x)));
        if (cond){ C._removeCond(i, cond); extra += ' and is no longer poisoned'; }
      }
      if (heal.cure && C && i >= 0){
        const cond = ['paralyzed', 'stunned', 'blinded', 'poisoned', 'deafened'].map(k => (now.conditions || []).find(x => String(x).toLowerCase() === k)).find(Boolean);
        if (cond){ C._removeCond(i, cond); extra += ' and is no longer ' + esc(String(cond).toLowerCase()) + ' (Physician’s Touch)'; }
      }
    }
    // (its record looked up after the heal: a heal can replace it)
    if (!temp && healTemp){ const t = healTemp.tgt; temp = { p: (t.isPC ? this._partyOf(t) : null) || state.combatants.find(y => y.id === t.id), n: healTemp.n, detail: healTemp.detail }; }
    if (temp && temp.p){
      const had = +temp.p.tempHp || 0;
      if (temp.n > had) temp.p.tempHp = temp.n;
      extra += ' — <strong>' + temp.n + '</strong> temporary hit points' + (temp.n > had ? '' : ' (it keeps its ' + had + ': they don’t stack)') + (temp.detail ? ' <span class="dim">(' + esc(temp.detail) + ')</span>' : '');
      panelDefs.party?._render?.();
    }
    if (group && group.p){
      group.p.rolls = [{ label: a.name + ' heals', total: group.total, text: group.text, at: Date.now(), from: 'tv', kind: 'damage', type: 'hit points', crit: false,
        id: typeof uid === 'function' ? uid() : String(Date.now()), many: group.many, temp: !!group.temp }].concat(group.p.rolls || []).slice(0, 6);
      extra += ' — <strong>' + group.total + '</strong> ' + (group.temp ? 'temporary ' : '') + 'hit points to give each creature picked' + (group.many < 20 ? ', up to ' + group.many : '') + ' <span class="dim">(' + esc(group.text) + ')</span>';
    }
    if (raged) extra += ' — raging' + (pounced ? ', and it can move up to half its Speed (Instinctive Pounce)' : '');
    // Tactical Shift (a 2024 fighter): "Whenever you activate Second Wind
    // with a Bonus Action, you can move up to half your Speed without
    // provoking Opportunity Attacks." Half its Speed more on the move
    // budget, and the next that far draws none. It was a note.
    if (/^Second Wind$/i.test(a.name) && who.isPC && typeof sktMoveKey === 'function' && sktMoveKey()){
      const rec = this._partyOf(who);
      if (rec && (((rec.sheet || {}).featureList) || []).some(f => f && f.name === 'Tactical Shift' && !f.info)){
        const mi = this._moveNow(who), ft = mi && mi.speed != null ? Math.floor(mi.speed / 2) : null;
        const live = state.combatants.find(x => x.id === who.id) || who;
        live.tshift = { k: sktMoveKey(), ft, from: mi ? mi.moved : 0 }; who.tshift = live.tshift;
        extra += ' — and it can move up to ' + (ft != null ? ft + ' ft' : 'half its Speed') + ' without provoking opportunity attacks (Tactical Shift)';
      }
    }
    // A feature that is a switch on the sheet (Bladesong, Innate Sorcery,
    // Sacred Weapon, Hexblade's Curse): on, as the sheet's own button turns
    // it — its AC, its bonus to hit, its advantage read that. Paid for above.
    // Only the use was spent here before, and the bladesinger's AC stayed put.
    const stRec = who.isPC ? this._partyOf(who) : null;
    const stS = stRec ? this._featureStates(stRec).find(s => s.key === a.name) : null;
    if (stS && !(stRec.active || {})[stS.key]){
      stRec.active = Object.assign({}, stRec.active, { [stS.key]: true });
      extra += ' — ' + esc(stS.label) + ' is on' + (stS.desc ? ' <span class="dim">(' + esc(stS.desc) + ')</span>' : '');
    }
    const line = `${a.name}${a.action ? ' (' + a.action + ')' : ''}${spent}`;
    this._log.unshift(`<strong>${esc(who.name)}</strong> — ${esc(line)}${heal ? ' · +' + heal.amt + ' HP' : ''}`);
    this._setResult(`<strong>${esc(who.name)}</strong> uses <strong>${esc(a.name)}</strong>${esc(spent)}${extra}.`, true);
    // Flurry of Blows ("Make two unarmed strikes"), Martial Arts' bonus
    // strike: those strikes, run as a Multiattack's are — a target for each.
    // Its Bonus Action, so they leave the Action alone.
    const ns = /^Make (one|two|three|four|\d+) unarmed strikes?\b/i.exec(String(a.desc || ''));
    const list = ns && who.isPC ? this._attacksFor(who) : [];
    const ua = list.findIndex(x => x && x.pc && /^Unarmed Strike\b/i.test(x.name) && x.dmgText);
    if (ns && ua >= 0){
      const n = ({ one: 1, two: 2, three: 3, four: 4 })[ns[1].toLowerCase()] || Math.min(10, +ns[1] || 1);
      const items = []; for (let k = 0; k < n; k++) items.push({ ai: ua, name: list[ua].name });
      this._queue = { srcId: who.id, name: who.name, items, i: 0, hits: 0, misses: 0, pc: true, bonus: flag === 'bonusUsed', label: a.name };
      this._setResultAppend(` <span class="dim">${esc(a.name)} — <b>${esc(list[ua].name)}</b>: pick a target.</span>`);
    }
    // War Priest, Battle Magic, Telekinetic Master: "make one attack with a
    // weapon as a Bonus Action" — that attack, any of their weapons (an
    // Unarmed Strike too where it says so), a target to pick. Only the Bonus
    // Action and the use were spent before, and the attack went nowhere.
    // Great Weapon Master ("make one attack with the same weapon as a Bonus
    // Action", 2014's "one melee weapon attack as a bonus action"): a melee
    // weapon's. Dual Wielder ("one extra attack as a Bonus Action … with a
    // different weapon"): the off-hand one, its modifier off as the sheet has it.
    const gwm = !ns && /\bmake one (?:attack with the same weapon|melee weapon attack) as a bonus action\b/i.test(String(a.desc || ''));
    const dwa = !ns && /\bmake one extra attack as a Bonus Action later on the same turn with a different weapon\b/i.test(String(a.desc || ''));
    // Polearm Master: "a melee attack with the opposite end of the weapon" —
    // a quarterstaff, a spear, a glaive, a halberd, a pike; a d4, bludgeoning.
    const pam = !ns && flag === 'bonusUsed' && who.isPC && /\bmake a melee attack with the opposite end of the weapon\b/i.test(String(a.desc || ''));
    if (pam){
      const wl = this._attacksFor(who);
      const ch = wl.map((x, ai) => x && x.pc && !x.spell && !x.ranged && !x.offhand && /\b(quarterstaff|spear|glaive|halberd|pike)\b/i.test(x.name) ? ai : -1).filter(ai => ai >= 0);
      if (ch.length){
        this._queue = { srcId: who.id, name: who.name, items: [Object.assign({ ai: ch[0], name: wl[ch[0]].name + ' (opposite end)', die: '1d4', dtype: 'bludgeoning' }, ch.length > 1 ? { choice: ch } : {})], i: 0, hits: 0, misses: 0, pc: true, bonus: true, label: a.name };
        this._setResultAppend(` <span class="dim">${esc(a.name)} — the opposite end, 1d4 bludgeoning: pick a target.</span>`);
      } else this._setResultAppend(` <span class="dim">${esc(a.name)} — only with a quarterstaff, a spear, or a heavy reach weapon.</span>`);
    }
    const wa = !ns && flag === 'bonusUsed' && who.isPC && (gwm || dwa || /\bmake one (?:weapon attack|attack with a weapon)/i.test(String(a.desc || '')));
    if (wa){
      const wl = this._attacksFor(who), un = /Unarmed Strike/i.test(String(a.desc || ''));
      let choice = wl.map((x, ai) => x && x.pc && !x.spell && !x.save && !x.offhand && !x.bonusAction && x.dmgText && (un || !/^Unarmed Strike/i.test(x.name)) && !(gwm && x.ranged) ? ai : -1).filter(ai => ai >= 0);
      if (dwa){ const oh = wl.map((x, ai) => x && x.pc && x.offhand && !x.ranged ? ai : -1).filter(ai => ai >= 0); if (oh.length) choice = oh; }
      if (choice.length){
        this._queue = { srcId: who.id, name: who.name, items: [Object.assign({ ai: choice[0], name: wl[choice[0]].name }, choice.length > 1 ? { choice } : {})], i: 0, hits: 0, misses: 0, pc: true, bonus: true, label: a.name };
        this._setResultAppend(` <span class="dim">${esc(a.name)} — one attack: pick a target${choice.length > 1 ? ' (any of their weapons)' : ''}.</span>`);
      }
    }
    save(); panelDefs.combat?._render?.(); this._render();
  },
  // Collapse state for the features row. A view preference, so localStorage
  // directly and not through save() — it is not campaign data and has no
  // business syncing to everyone else's screen.
  _actsOpen(){
    try { return localStorage.getItem('skt-tv-acts-v1') === '1'; } catch(e){ return false; }
  },
  _toggleActs(){
    try { localStorage.setItem('skt-tv-acts-v1', this._actsOpen() ? '0' : '1'); } catch(e){}
    this._actMenu = null;
    this._render();
  },
  // The chip label, kept short on purpose. The full cost is one click away in
  // the detail panel and on hover, and the pool's own pips are directly below
  // the row — repeating "· 5/6" fifteen times was most of the clutter.
  _actShort(a){
    return sktActionShort(a.action) + (a.resource ? ' ·' + (a.amount || 1) : '');
  },
  _actTip(a){
    const cost = this._actCostLabel(a);
    return [a.name, a.feature && a.feature !== a.name ? a.feature : '',
            a.action, cost, a.uses].filter(Boolean).join(' · ');
  },
  // What the feature actually does, straight off the character's sheet. The
  // chips are deliberately terse, so this is where the answer to "what does
  // Hand of Harm do again" lives — and it is also where using it happens, so
  // a mis-tap on a chip costs nothing.
  _renderActDetail(c, a){
    const problem = this._actProblem(c, a);
    const cost = this._actCostLabel(a);
    const meta = [a.feature && a.feature !== a.name ? a.feature : '',
                  a.action, cost, a.uses].filter(Boolean).join(' · ');
    return `<div class="tv-featdet">
      <div class="tv-featdet-h">
        <b>${esc(a.name)}</b>
        <span>${esc(meta)}</span>
        <button class="tv-featdet-x" data-tv="actclose" aria-label="Close">✕</button>
      </div>
      ${a.desc ? `<p>${esc(a.desc)}</p>`
               : `<p class="dim">The sheet doesn't describe this one.</p>`}
      <div class="tv-featdet-f">
        ${problem ? `<span class="dim">${esc(problem)}</span>`
                  : `<button class="btn primary" data-tv="actuse"
                       data-id="${esc(c.id)}" data-i="${a.i}">Use</button>`}
      </div>
    </div>`;
  },
  // "1 Focus Point", not "1 Focus Points" — the pool is named in the plural
  // because that is how it is tracked, but a cost of one reads wrong that way.
  _actCostLabel(a){
    if (!a.res) return '';
    const n = a.amount || 1;
    const unit = (n === 1) ? String(a.res).replace(/s$/, '') : a.res;
    return a.pool ? `${n} ${unit} · ${a.pool.current}/${a.pool.max}` : `${n} ${unit}`;
  },
  // Spends for real: this writes to state.party, which is the party tracker's
  // own array, then repaints that panel and saves.
  // What a reaction costs: the table's, or the button's own pool (Stone's
  // Endurance's uses).
  _costOf(r){ return this.COST[r.name] || (r.res ? { res: r.res, n: r.resN || 1 } : r.slotCost ? { slot: r.slotCost } : null); },
  // A spell its species or a feat lets it cast once without a slot (a
  // tiefling's Hellish Rebuke), not yet used: { lvl } — the level the trait
  // gives ("as a 2nd-level spell"), else the spell's own. Or null.
  _freeCast(c, name){
    const p = this._partyOf(c), sh = (p && p.sheet) || {};
    const daily = [].concat((typeof sktSpeciesFreeDaily === 'function' && p ? sktSpeciesFreeDaily(p) : (sh.speciesSpells || {}).daily) || [], ...((sh.featSpells || []).map(g => (g && g.daily) || [])));
    if (!daily.includes(name) || (p.freeUsed || {})[name]) return null;
    const en = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('\\b' + en + '\\b[^.]*?\\bas a (\\d)(?:st|nd|rd|th)[- ]level spell', 'i');
    const f = (sh.featureList || []).find(x => x && re.test(String(x.text || '')));
    return { lvl: f ? +re.exec(String(f.text))[1] : 1 };
  },
  _payCost(c, r){
    if (r && r.rawName && !c.isPC){
      if (/\(Recharge \d/i.test(r.rawName)) this._markRechargeSpent(c, r.rawName);
      if (/\(\d+\/Day\)/i.test(r.rawName)) c.usesSpent = Object.assign({}, c.usesSpent, { [r.rawName]: (+((c.usesSpent || {})[r.rawName]) || 0) + 1 });
    }
    const k = this._costOf(r); if (!k) return '';
    // (a free cast first, where the species or a feat gives one)
    const fc = k.slot ? this._freeCast(c, r.name) : null;
    if (fc){ const p = this._partyOf(c); p.freeUsed = Object.assign({}, p.freeUsed, { [r.name]: 1 }); panelDefs.party?._render?.(); return 'free cast, L' + fc.lvl; }
    let spent = '';
    if (k.res){
      const pool = this._pool(c, k.res);
      if (pool){ pool.current = Math.max(0, pool.current - (k.n || 1)); spent = `${k.res} ${pool.current}/${pool.max}`; }
    }
    if (k.slot){
      const s = this._slot(c, k.slot);
      if (s){
        s.slot.expended = (s.slot.expended || 0) + 1;
        spent = `slot L${s.lvl} ${(s.slot.total || 0) - s.slot.expended}/${s.slot.total || 0}`;
      }
    }
    if (spent){ panelDefs.party?._render?.(); }
    return spent;
  },

  // ─── The map ──────────────────────────────────────────────────────────────
  // Battlemap's own tokens, matched the same way every other cross-panel link
  // in this app matches them: by name. Positions are stage pixels; one square
  // is _csScreen() of them.
  _bm(){ return panelDefs.battlemap || null; },
  // The battle map only reads its own saved state when it mounts, so a DM who
  // has never opened it this session would see an empty map here and — worse —
  // silently lose every reach test, since a creature with no token is treated
  // as distance-unknown. So: live panel when there is one, its saved state when
  // there isn't. The fallback is READ-ONLY on purpose. Writing tokens back into
  // skt-battlemap-v1 from here would mean reproducing battlemap's serializer,
  // and a partial write would destroy the fog and drawings stored beside them.
  _mapSrc(){
    const B = this._bm();
    if (B && Array.isArray(B._tokens) && B._tokens.length){
      let cs = B._cellSize || 50;
      try { if (B._csScreen) cs = B._csScreen() || cs; } catch(e){}
      return { live:true, tokens:B._tokens, cs, cols:B._cols || 24, rows:B._rows || 18,
               gridType:B._gridType || 'square', bgPath:B._bgMapPath || null,
               bgScale:B._bgMapScale || 1,
               rotation:((B._mapRotation || 0) % 360 + 360) % 360,
               snap:!!B._snapToGrid,
               gridOffsetX:B._gridOffsetX || 0, gridOffsetY:B._gridOffsetY || 0,
               gridColor:B._gridColor || null,
               gridOpacity:B._gridOpacity, gridWidth:B._gridWidth,
               ftPerCell:+B._ftPerCell > 0 ? +B._ftPerCell : 5, diagRule:B._diagRule || 'five',
               light:B._light || 'bright',
               drawings:Array.isArray(B._drawings) ? B._drawings : [] };
    }
    try {
      const d = JSON.parse(localStorage.getItem('skt-battlemap-v1') || 'null');
      if (d && Array.isArray(d.tokens)){
        return { live:false, tokens:d.tokens, cols:d.cols || 24, rows:d.rows || 18,
                 cs: (d.cellSize || 50) * (d.bgMapPath ? (d.bgMapScale || 1) : 1),
                 gridType:d.gridType || (d.showGrid === false ? 'none' : 'square'),
                 bgPath:d.bgMapPath || null, bgScale:d.bgMapScale || 1,
                 rotation:((d.mapRotation || 0) % 360 + 360) % 360,
                 snap:!!d.snapToGrid,
                 gridOffsetX:d.gridOffsetX || 0, gridOffsetY:d.gridOffsetY || 0,
                 gridColor:d.gridColor || null,
                 gridOpacity:d.gridOpacity, gridWidth:d.gridWidth,
                 ftPerCell:+d.ftPerCell > 0 ? +d.ftPerCell : 5, diagRule:d.diagRule || 'five',
                 light:d.light || 'bright',
                 drawings:Array.isArray(d.drawings) ? d.drawings : [] };
      }
    } catch(e){}
    return { live:false, tokens:[], cs:50, cols:24, rows:18, gridType:'square',
             bgPath:null, bgScale:1, rotation:0, snap:false,
             gridOffsetX:0, gridOffsetY:0, gridColor:null,
             gridOpacity:60, gridWidth:1, ftPerCell:5, diagRule:'five', drawings:[] };
  },
  _map(){ return this._mapCache || (this._mapCache = this._mapSrc()); },

  // The map art. Normally the battle map has already loaded it into
  // _mapBgImage; when that panel has never been opened it hasn't, and the
  // thumbnail would fall back to a bare grid on a session that plainly has a
  // map. One load per path, cached, and a re-place when it arrives.
  _bgImage(){
    const src = this._map();
    if (typeof _mapBgImage !== 'undefined' && _mapBgImage && src.live) return _mapBgImage;
    if (!src.bgPath) return null;
    if (this._bgCache && this._bgCache.path === src.bgPath) return this._bgCache.img;
    const img = new Image();
    const path = src.bgPath;
    this._bgCache = { path, img: null };
    img.onload = () => {
      if (this._bgCache && this._bgCache.path === path){
        this._bgCache.img = img;
        this._placeTokens();
      }
    };
    // An uploaded map ("sktblob:<id>") is kept in the database, not a file:
    // assetUrl made it img/sktblob%3A… — a picture that cannot exist, so an
    // uploaded map never showed here. Fetched the way the battle map fetches
    // it, through its cache, so the two share one download.
    const B = this._bm();
    if (B && B._isSharedUpload && B._isSharedUpload(path)){
      if (typeof window.sktMapBlobGet !== 'function') return null;
      B._fetchBlob(B._blobIdOf(path)).then(data => {
        if (data && this._bgCache && this._bgCache.path === path) img.src = data;
      }, () => { if (this._bgCache && this._bgCache.path === path) this._bgCache = null; });
      return null;
    }
    img.src = assetUrl(path);
    return null;
  },

  // Which slice of the battle map to show. Not the whole thing: a 24×18 map
  // with the fight happening in one corner renders as five dots in the top
  // left of a mostly-empty grid, which tells the DM nothing they can use. So
  // the thumbnail frames the creatures, padded, with a floor so two adjacent
  // tokens don't fill the box.
  //
  // The aspect ratio is forced to match the box because otherwise the cells
  // come out rectangular, and a grid whose squares aren't square is actively
  // misleading about distance — the one thing this map exists to show.
  _viewport(){
    if (this._drag && this._vp) return this._vp;      // don't pan under a drag
    const m = this._map(), cs = m.cs || 50;
    const RATIO = 1.45, PAD = 2, MINW = 10, MINH = 7;
    // Frame the FIGHT, not the map. Framing every token meant one creature
    // parked twenty squares away — a scout, or someone left behind by the
    // last scene — stretched the box to 37x25 on a real campaign and shrank
    // every cell to 7px. So: anchor on whoever is acting and take only what
    // is within reach of the action. A token further out is still on the map,
    // it just doesn't get to decide the zoom.
    //
    // NEAR is generous on purpose — 14 squares is 70 ft, past any melee reach
    // and most spell ranges, so the whole engagement stays in frame and only
    // genuine stragglers drop out.
    const NEAR = 14;
    const cur = this._tokenFor(this._active());
    const inFrame = cur
      ? m.tokens.filter(t => Math.max(Math.abs(t.x - cur.x), Math.abs(t.y - cur.y)) / cs <= NEAR)
      : m.tokens;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    (inFrame.length ? inFrame : m.tokens).forEach(t => {
      const x = Math.round(t.x / cs), y = Math.round(t.y / cs);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    });
    if (!isFinite(x0)) return (this._vp = { x:0, y:0, w:Math.min(MINW, m.cols), h:Math.min(MINH, m.rows) });
    x0 -= PAD; y0 -= PAD; x1 += PAD + 1; y1 += PAD + 1;   // +1: a token fills its own square
    let w = Math.max(MINW, x1 - x0), h = Math.max(MINH, y1 - y0);
    if (w / h < RATIO) w = Math.ceil(h * RATIO); else h = Math.ceil(w / RATIO);
    // Manual zoom on top of the automatic framing. The auto frame is a good
    // default and a bad cage: sometimes you want the next room, sometimes one
    // corner of a melee. Fewer cells in the box = more zoomed in, so the
    // multiplier divides. MINCELL keeps a zoom-in from collapsing to a single
    // square you can no longer aim in.
    const z = this._mapZoom || 1;
    const MINCELL = 4;
    w = Math.max(MINCELL, Math.round(w / z));
    h = Math.max(MINCELL, Math.round(h / z));
    w = Math.min(w, m.cols); h = Math.min(h, m.rows);
    // Zoomed IN, frame the actor rather than the group — the group no longer
    // fits, and the creature whose turn it is outranks the bounding box.
    if (z > 1 && cur){ x0 = x1 = cur.x / cs; y0 = y1 = cur.y / cs; }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // The AUTO frame rounds to whole cells so a fresh turn lands tidily; the
    // manual pan must not, or releasing a drag snapped the map to the nearest
    // cell — up to half a square of jump at the exact moment you let go, which
    // is the most visible moment there is. Add the pan after the rounding and
    // let the origin be fractional; every consumer of vp.x/vp.y is continuous
    // maths, so nothing else cares.
    const x = Math.max(0, Math.min(Math.round(cx - w / 2) + (this._panX || 0), m.cols - w));
    const y = Math.max(0, Math.min(Math.round(cy - h / 2) + (this._panY || 0), m.rows - h));
    return (this._vp = { x, y, w, h });
  },
  // Name matching, forgiving in the ways real data is inconsistent: exact
  // first, then trimmed and case-folded, then the group base name a numbered
  // duplicate carries ("Ogre 1 2" → "Ogre"). Strict equality matched two of
  // eight creatures in a real fight.
  // Both live in js/core/utils.js now. The auto-token reconciler has to make
  // exactly the same call about whether a token already exists, and a second
  // copy of this rule drifting from the first is how the map ended up drawing
  // two of eight creatures in the first place.
  _norm(s){ return sktNormName(s); },
  _tokenFor(c){ return sktTokenForCombatant(this._map().tokens, c); },
  // The reverse lookup, for drawing the map rather than the order.
  _combatantForToken(t){
    if (!t) return null;
    const order = this._order();
    const exact = order.find(c => c.name === t.label);
    if (exact) return exact;
    const n = this._norm(t.label);
    return order.find(c => this._norm(c.name) === n)
        || order.find(c => c.baseName && this._norm(c.baseName) === n)
        || (t.baseName ? order.find(c => this._norm(c.name) === this._norm(t.baseName)) : null)
        || null;
  },
  _cs(){ return this._map().cs || 50; },
  // 5e counts a diagonal as 5 ft like any other square, so the metric is
  // Chebyshev — unless the map is set to the DMG's 5-10-5 or the true
  // distance (sktGridFeet), which reach and opportunity attacks then follow.
  // How much ground one cell covers, as the MAP says rather than as this
  // panel assumes. It was a literal 5 in three places, which is right for a
  // dungeon and wrong by a factor of thousands on an overland map.
  _ftPerCell(){ const n = +this._map().ftPerCell; return n > 0 ? n : 5; },
  // (on squares only: a hex is a hex whichever way you go)
  _diagRule(){ const m = this._map(); return m.gridType === 'hex' ? 'five' : (m.diagRule || 'five'); },
  _feetBetween(a, b){
    const ta = this._tokenFor(a), tb = this._tokenFor(b);
    if (!ta || !tb) return null;                 // not on the map: unknown, not zero
    return this._edgeFeet(ta, tb);
  },
  // From the nearest square of one creature to the nearest of the other. Token
  // x/y is the centre, so centre-to-centre put a 2×2 giant standing next to
  // the fighter at 10 ft: out of reach, no opportunity attack, no "within 5
  // feet" auto-crit. Each axis loses the half-widths beyond one square.
  _edgeFeet(ta, tb){
    const cs = this._cs() || 50;
    const span = ((ta.size || 1) + (tb.size || 1)) / 2 - 1;
    // A hex map counts hexes (sktHexSteps), as the battle map's ruler does;
    // the square-grid sum below read eight hexes along a row as six.
    const m = this._map();
    if (m.gridType === 'hex' && typeof sktHexSteps === 'function'){
      const sc = m.bgPath ? (m.bgScale || 1) : 1, wrap = v => (((v || 0) * sc) % cs + cs) % cs;
      return this._withHeight(Math.max(0, sktHexSteps(ta.x, ta.y, tb.x, tb.y, cs, wrap(m.gridOffsetX), wrap(m.gridOffsetY)) - Math.max(0, Math.round(span))) * this._ftPerCell(), ta, tb, span, 'five');
    }
    const ax = Math.max(0, Math.abs(ta.x - tb.x) / cs - Math.max(0, span));
    const ay = Math.max(0, Math.abs(ta.y - tb.y) / cs - Math.max(0, span));
    return this._withHeight(sktGridFeet(ax, ay, this._diagRule(), this._ftPerCell()), ta, tb, span, this._diagRule());
  },
  // A flyer 30 ft up is 30 ft from the fighter under it, not 0: the height
  // between two creatures is one more axis, counted the map's way (5-5-5: the
  // longer of the two; 5-10-5: every second diagonal 10; or straight).
  // Creatures are as tall as they are wide, so a Large one's span counts up
  // as it does across.
  _withHeight(ft, ta, tb, span, rule){
    const per = this._ftPerCell();
    if (!(+ta.elev || +tb.elev) || !(per > 0)) return ft;
    // Between the middles of the two (a creature stands on its height and
    // reaches up its size), less the span as across: an ogre on the ground
    // and a hawk 10 ft up over it are touching.
    const mid = t => (+t.elev || 0) / per + (+t.size || 1) / 2;
    const az = Math.max(0, Math.abs(mid(ta) - mid(tb)) - Math.max(0, span));
    if (!az) return ft;
    return sktGridFeet(ft / per, az, rule, per);
  },
  // Conditions that change an attack roll, and nothing else. The panel has
  // tracked and displayed twelve of them for a long time while every roll
  // ignored all twelve: a prone, restrained or paralysed target was attacked
  // exactly like a healthy one.
  //
  // Only the unambiguous ones are here. Charmed, Grappled, Deafened and
  // Incapacitated have no direct effect on an attack roll, so they are
  // absent rather than guessed at.
  _COND_ATTACKER_DIS: ["blinded", "poisoned", "prone", "restrained"],
  _COND_TARGET_ADV: ["blinded", "paralyzed", "petrified", "restrained",
                     "stunned", "unconscious"],
  // "A hit against a paralysed or unconscious creature is a critical hit if
  // the attacker is within 5 feet." Needs the distance, so it degrades to
  // nothing when either token is missing rather than guessing a crit.
  _COND_AUTOCRIT: ["paralyzed", "unconscious"],
  _hasCond(c, name){
    // A character at 0 hit points (and not dead) IS unconscious, whether or not
    // the condition was added: attacks have advantage, a hit within 5 ft
    // crits, and it takes no reactions.
    if (name === 'unconscious' && c && c.isPC && !c.dead && (c.hp || 0) <= 0 && (c.hpMax || 0) > 0) return true;
    return !!(c && Array.isArray(c.conditions)
      && c.conditions.some(x => String(x).trim().toLowerCase() === name));
  },
  // Feet between two combatants, or null when either has no token. Chebyshev,
  // like every other distance in this panel.
  _ftBetween(a, b){
    const ta = this._tokenFor(a), tb = this._tokenFor(b);
    if (!ta || !tb || ta.x == null || tb.x == null) return null;
    return this._edgeFeet(ta, tb);
  },
  // What the two creatures’ conditions do to this attack roll.
  _condMods(attacker, target){
    const adv = [], dis = [];
    let autoCrit = false;
    // (Table rules: conditions off — each condition's line below asks this.)
    const cr = sktRuleOn('condRolls');
    if (cr) this._COND_ATTACKER_DIS.forEach(n => {
      if (this._hasCond(attacker, n)) dis.push(n);
    });
    // Frightened is disadvantage only "while the source of your fear is
    // within line of sight", and nothing here records what frightened them.
    // Applied, because the thing you are swinging at usually IS the source,
    // and labelled, because sometimes it is not.
    if (cr && this._hasCond(attacker, "frightened")) dis.push("frightened (if the source is in sight)");
    if (cr && this._hasCond(attacker, 'haunted')) dis.push('haunted');
    { const cu = cr && sktCurseOf(attacker); if (cu && cu.curse === 'atk' && target && cu.cby === target.id) dis.push('cursed'); }
    if (cr && this._hasCond(attacker, 'scalded')) dis.push('scalded');
    if (cr && this._hasCond(target, 'outlined')) adv.push('target outlined');
    if (cr) this._COND_TARGET_ADV.forEach(n => {
      if (this._hasCond(target, n)) adv.push("target " + n);
    });
    // Prone cuts both ways: advantage in melee, disadvantage at range.
    if (cr && this._hasCond(target, "prone")){
      const ft = this._ftBetween(attacker, target);
      if (ft == null) adv.push("target prone (assuming melee — no tokens to measure)");
      else if (ft <= 5) adv.push("target prone, within 5 ft");
      else dis.push("target prone, " + ft + " ft away");
    }
    if (cr && this._COND_AUTOCRIT.some(n => this._hasCond(target, n))){
      const ft = this._ftBetween(attacker, target);
      if (ft != null && ft <= 5) autoCrit = true;
    }
    // Reckless Attack: "attack rolls against you have advantage until your
    // next turn" — the switch on the character's sheet, which the tracker
    // turns off as their turn begins.
    const tp = target && target.isPC ? this._partyOf(target) : null;
    if (tp && tp.active && tp.active['Reckless Attack']) adv.push('target attacking recklessly');
    // A darkmantle attached: "can attack no other creature except the target but has advantage on its attack rolls"
    if (attacker && target && attacker.attachedTo && attacker.attachedTo.adv && attacker.attachedTo.id === target.id) adv.push('attached to it');
    // …and a monster's Reckless (a 2014 berserker, a minotaur), taken at the
    // start of its turn: until the start of its next.
    else if (target && !target.isPC && target.reckless) adv.push('target attacking recklessly');
    // Invisible: "attack rolls against the creature have disadvantage, and
    // the creature's attack rolls have advantage" — unless the other one can
    // see it anyway: blindsight or truesight that reaches.
    if (cr && this._invisNow(attacker) && !this._seesUnseen(target, attacker)) adv.push('invisible');
    if (cr && this._invisNow(target) && !this._seesUnseen(attacker, target)) dis.push('target invisible');
    if (panelDefs.combat?._wardedFrom?.(target, attacker)) dis.push('Protection from Evil and Good');
    if (target && (tp || target).concentration === 'Blur' && !this._seesUnseen(attacker, target)) dis.push('target blurred');
    // 2024 Grappled: "disadvantage on attack rolls against any target other
    // than the grappler" — known when the grapple came from a hit here, and
    // over when the grappler is gone or can't act.
    // Grappler: advantage on attacks against the creature it is grappling.
    if (attacker && attacker.isPC && target && target.grappledBy && target.grappledBy.id === attacker.id && this._hasCond(target, 'grappled')
        && (((this._partyOf(attacker) || {}).sheet || {}).featureList || []).some(f => f && f.name === 'Grappler' && !f.info)) adv.push('grappling it (Grappler)');
    const gb = attacker && attacker.grappledBy;
    if (cr && gb && target && this._hasCond(attacker, 'grappled') && gb.id !== target.id && this._edOf(attacker) !== '2014'){
      const g = this._order().find(o => o.id === gb.id);
      if (g && (g.hp || 0) > 0 && !this._incap(g)) dis.push('grappled by ' + g.name);
    }
    // Hidden (the Hide action): unseen, so it works both ways like Invisible
    // — and blindsight or truesight that reaches still finds it.
    if (attacker && attacker.hidden && !this._invisNow(attacker) && !this._seesUnseen(target, attacker)) adv.push('hidden');
    if (target && target.hidden && !this._invisNow(target) && !this._seesUnseen(attacker, target)) dis.push('target hidden');
    // Out of sight on the map: darkness its eyes don't reach, magical
    // darkness, a wall between. Attacking what you can't see is at
    // disadvantage; being attacked by what you can't see, the other way round.
    const sight = this._sightBetween(attacker, target);
    if (sight){
      if (!sight.aSeesT && !dis.some(x => /^target (invisible|hidden)/.test(x))) dis.push('can’t see the target (' + sight.why + ')');
      if (!sight.tSeesA && !adv.some(x => /^(invisible|hidden)/.test(x))) adv.push('the target can’t see it (' + sight.why + ')');
    }
    // Pack Tactics: "advantage on an attack roll against a creature if at
    // least one of the wolf's allies is within 5 feet of the creature and the
    // ally isn't incapacitated." Its side is its allies (monsters, or the
    // party); measured on the map, so with no tokens it adds nothing. A
    // druid in a wolf's shape has it too (combat.js _hasTrait).
    const C = panelDefs.combat;
    if (attacker && target && C && typeof C._hasTrait === 'function' && C._hasTrait(attacker, /^Pack Tactics\b/i)){
      const ally = this._allyBeside(attacker, target);
      if (ally) adv.push('pack tactics — ' + ally.name + ' beside the target');
    }
    // "Attack rolls against the displacer beast have disadvantage" (its
    // Displacement, a quickling's Blurred Movement, a harvester devil's
    // Diabolic Ward). Nothing read them.
    const blur = this._blurOf(target);
    if (blur) dis.push('target’s ' + blur);
    return { adv, dis, autoCrit };
  },
  // The trait's name, while it works: not while the creature is
  // incapacitated, nor at a speed of 0 where it says so (grappled,
  // restrained); not after a hit disrupts a 2014 displacer beast's ("until
  // the end of its next turn"), nor after a harvester devil's own attack
  // roll ("until the start of its next turn").
  _blurTrait(t){
    if (!t || t.isPC) return null;
    return this._rawList((this._entryOf(t) || {})._raw, ['special_abilities', 'trait'])
      .find(x => /^Attack rolls against (?:it|the [\w' -]+?) have disadvantage\b|\bcausing attack rolls against it to have disadvantage\b/i.test(String(x.text || ''))) || null;
  },
  _blurOf(t){
    const tr = this._blurTrait(t); if (!tr) return '';
    if (this._incap(t)) return '';
    const tx = String(tr.text || '');
    if (/\bspeed (?:of|is) 0\b|\brestrained\b/i.test(tx) && (t.conditions || []).some(k => /^(grappled|restrained)\b/i.test(String(k)))) return '';
    if (t.dispOff || t.dispAtk) return '';
    return tr.name.replace(/\s*\(.*$/, '');
  },
  // A hit that disrupts it, or its own attack roll that suppresses it: kept on it.
  _blurBreak(t, how){
    const tr = this._blurTrait(t); if (!tr) return;
    const tx = String(tr.text || '');
    const live = (state.combatants || []).find(x => x.id === t.id) || t;
    if (how === 'hit' && /\bIf it is hit by an attack, this trait is disrupted until the end of its next turn\b/i.test(tx)){
      live.dispOff = { left: live.id === state.activeCombatantId ? 2 : 1 }; t.dispOff = live.dispOff;
    }
    if (how === 'atk' && /\bmakes an attack roll, this trait is suppressed until the start of its next turn\b/i.test(tx)){ live.dispAtk = true; t.dispAtk = true; }
  },
  // One of the attacker's allies within 5 ft of the target who isn't
  // incapacitated (measured on the map; no tokens, no ally) — or null.
  _allyBeside(attacker, target){
    return this._order().find(o => o !== attacker && o !== target && this._sideOf(o) === this._sideOf(attacker) && (o.hp || 0) > 0 && !this._incap(o)
      && (f => f != null && f <= 5)(this._ftBetween(o, target))) || null;
  },
  // A trait's text off the stat block ("Martial Advantage" → its sentence).
  _flyby(c){
    if (!c) return false;
    if (c.isPC){ const raw = this._wsRaw(this._wsOf(c)); return !!raw && this._rawList(raw, ['special_abilities', 'trait']).some(t => /^Flyby\b/i.test(String(t.name || ''))); }
    return !!this._traitText(c, /^Flyby\b/i);
  },
  _traitText(c, re){
    const C = panelDefs.combat; if (!c || c.isPC || !C || typeof C.statBlockFor !== 'function') return '';
    const e = C.statBlockFor(c), raw = e && (e._raw || e);
    const t = raw && [].concat(raw.special_abilities || [], raw.trait || []).find(x => x && re.test(String(x.name || '')));
    if (!t) return '';
    const txt = String(t.desc || t.text || (Array.isArray(t.entries) ? t.entries.join(' ') : ''));
    return typeof sktPlainEntries === 'function' ? sktPlainEntries(txt) : txt;
  },
  // In the sun: Sunlight Sensitivity's disadvantage — a stat block's trait,
  // or a character's (a 2014 drow or kobold).
  _sunSensitive(c){
    if (!c) return false;
    if (c.isPC) return (((this._partyOf(c) || {}).sheet || {}).featureList || []).some(f => /^Sunlight Sensitivity\b/i.test(f.name || ''));
    const C = panelDefs.combat;
    return !!(C && typeof C._hasTrait === 'function' && C._hasTrait(c, /^Sunlight Sensitivity\b/i))
      || !!(this._sunHyper(c) || {}).dis;
  },
  // Sunlight Hypersensitivity (a vampire's, a bodak's): disadvantage on
  // attack rolls and ability checks while in sunlight, and its radiant
  // damage as its turn starts (the tracker's). → { name, dmg, dis } or null.
  _sunHyper(c){
    const C = panelDefs.combat;
    const h = c && !c.isPC && C && typeof C._sunHyper === 'function' ? C._sunHyper(c) : null;
    return h && (h.dis || h.dmg) ? h : null;
  },
  // Light Sensitivity (a cloaker, a shadow demon, a darkling, a meenlock):
  // "While in bright light, the cloaker has disadvantage on attack rolls"
  // (a 2024 shadow demon's, ability checks too). → { name, checks } or null.
  _lightSensitive(c){
    if (!c || c.isPC) return null;
    const tx = this._traitText(c, /^Light Sensitivity\b/i);
    if (!tx || !/\bbright light\b[^.]*disadvantage on [^.]*attack rolls/i.test(tx)) return null;
    return { name: 'light sensitivity', checks: /disadvantage on ability checks/i.test(tx) };
  },
  // In bright light: the scene's sunlight (the switch), or the map's light
  // where its token stands — when the map's light is set (dim or dark, or
  // walls); a map left at its default is taken as unknown, not as lit.
  _inBrightLight(c){
    if (state.combatSunlight) return true;
    if (typeof sktSightSrc !== 'function' || typeof sktLightAt !== 'function') return false;
    const S = sktSightSrc(this._map()); if (!S || !S.on) return false;
    const tok = this._tokenFor(c); if (!tok || tok.x == null) return false;
    return sktLightAt(S, tok.x, tok.y, +tok.elev || 0) >= 2;
  },
  // Whether `who` sees `other` though it is invisible: a monster's
  // blindsight or truesight, as far as it reaches (unknown distance: no).
  // (A character's too, from its sheet: Blind Fighting's 10 ft of blindsight,
  // 2024 Skulker's — this read monsters' stat blocks only.)
  // Invisible, and getting the good of it: not while a Starry Wisp's light
  // outlines it.
  // Mirror Image, on what is being attacked. 2024: a hit, and a d6 for each
  // duplicate left: a 3 or more on any, and one of them is hit instead and
  // gone. 2014: a d20 first (6, 8 or 11 and up with three, two or one left)
  // turns the attack on a duplicate, which has AC 10 + its Dexterity.
  _mirrored(c, t, hit, total, natCrit){
    if (!this._hasCond(t, 'mirrored') || this._seesUnseen(c, t) || this._hasCond(c, 'blinded')) return null;
    const C = panelDefs.combat, live = (state.combatants || []).find(x => x.id === t.id) || t, n = live.images == null ? 3 : +live.images; if (!(n > 0)) return null;
    const left = () => { live.images = t.images = n - 1; if (n > 1) return (n - 1) + ' left'; Object.assign(live, C._dropCondWith(live, (live.conditions || []).find(x => /^mirrored$/i.test(x)))); return 'the last one'; };
    if (this._edOf(t) === '2014'){
      const d = this._d(20), need = n >= 3 ? 6 : n === 2 ? 8 : 11; if (d < need) return { note: 'Mirror Image: d20 ' + d + ', not a duplicate' };
      const p = t.isPC ? this._partyOf(t) : null, dex = p ? Math.floor((+((p.abilities || {}).dex) || 10) / 2) - 5 : Math.floor((+(((this._entryOf(t) || {})._raw || {}).dexterity) || 10) / 2) - 5;
      return { took: true, note: 'Mirror Image: d20 ' + d + ', at a duplicate' + (natCrit || total >= 10 + dex ? ', destroyed (' + left() + ')' : ' — missed it too') };
    }
    if (!hit) return null;
    const ds = Array.from({ length: n }, () => this._d(6)), took = ds.some(x => x >= 3);
    return { took, note: 'Mirror Image: d6 ' + ds.join(', ') + (took ? ' — a duplicate is hit instead (' + left() + ')' : ' — not a duplicate') };
  },
  _invisNow(c){ return !!c && this._hasCond(c, 'invisible') && !c.outlined && !this._hasCond(c, 'outlined'); },
  _seesUnseen(who, other){
    if (!who) return false;
    const sn = typeof sktSenses === 'function' ? sktSenses(who) : {};
    const reach = Math.max(0, sn.blindsight || 0, sn.truesight || 0);
    if (!reach) return false;
    const ft = this._ftBetween(who, other);
    return ft != null && ft <= reach;
  },
  // Who sees whom on the map ({aSeesT, tSeesA, why}), or null when the map
  // has nothing to hide in (bright light, no walls) or either has no token.
  _sightBetween(a, t){
    if (typeof sktSightSrc !== 'function' || !a || !t || !sktRuleOn('unseen')) return null;
    const S = sktSightSrc(this._map());
    if (!S.on) return null;
    const ta = this._tokenFor(a), tt = this._tokenFor(t);
    if (!ta || !tt || ta.x == null || tt.x == null) return null;
    const aSeesT = sktCanSee(S, ta, tt), tSeesA = sktCanSee(S, tt, ta);
    if (aSeesT && tSeesA) return null;
    const why = S.walls.length && sktWallBetween(S, ta.x, ta.y, tt.x, tt.y) ? 'a wall between' : (sktFogBetween(S, ta.x, ta.y, ta.elev, tt.x, tt.y, tt.elev) || { nm: 'darkness' }).nm;
    return { aSeesT, tSeesA, why };
  },
  // Can't act: no Pack Tactics help, no threat to a ranged attacker.
  _INCAP: ['incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious'],
  _incap(c){ return this._INCAP.some(n => this._hasCond(c, n)); },
  // Charmed: "can't attack the charmer or target the charmer with damaging
  // abilities or magical effects" — refused, and said why.
  _charmBlocks(c, t){
    const by = c && c.charmedBy;
    if (!sktRuleOn('charm') || !by || !t || by.id !== t.id || !this._hasCond(c, 'charmed')) return false;
    this._setResult(`<span class="dim"><strong>${esc(c.name)}</strong> is charmed by ${esc(t.name)} — it can’t attack ${esc(t.name)} or target it with harmful effects.</span>`, true);
    this._render();
    return true;
  },
  // 2014 surprise: no move, action or reaction until its first turn ends
  // (2024's is only initiative at disadvantage).
  _surprisedNow(c){ return !!(c && c.surprised) && this._edOf(c) === '2014' && sktRuleOn('surprise'); },
  // What a spell has done to it that is no condition in the book, for its
  // turn (SKT_SPELL_STATES); a confused creature's d10, rolled here or typed.
  _stateNote(c){
    const on = Object.keys(SKT_SPELL_STATES).filter(n => sktInState(c, n)); if (!on.length) return '';
    return on.map(n => {
      let more = n === 'Slowed' && c.id === state.activeCombatantId && !!c.actionUsed !== !!c.bonusUsed ? ' <b>' + (c.actionUsed ? 'Its action is used: no Bonus Action.' : 'Its Bonus Action is used: no action.') + '</b>' : '';
      if (n === 'Confused' && c.id === state.activeCombatantId){
        const r = c.confused && c.confused.k === this._turnKey() ? c.confused : null;
        more = r ? ' <b>This turn, a ' + r.n + ': ' + esc(sktConfusionRow(r.n)) + (r.dir ? ' (' + esc(r.dir) + ')' : '') + '.</b>'
          : ` <span class="tv-confroll"><button class="btn small primary" data-tv="confroll" data-id="${esc(c.id)}">Roll the d10</button><input type="number" min="1" max="10" placeholder="d10" aria-label="The d10 rolled at the table"><button class="btn small" data-tv="confset" data-id="${esc(c.id)}">Typed</button></span>`;
      }
      const cu = n === 'Cursed' ? sktCurseOf(c) : null;
      if (cu && cu.curse === 'turn' && c.id === state.activeCombatantId) more = this._noteSave(c, 'cursed', cu.cdc, c.cursed, this._edOf(c) === '2014' ? 'its action is wasted this turn' : 'it can only take the Dodge action this turn', 'it acts as it likes');
      return `<div class="tv-incap tv-state" role="note">${SKT_SPELL_STATES[n].good ? '' : '⚠ '}<b>${esc(n)}</b> — ${esc(cu ? sktCurseLine(cu, cu.cname || 'its caster') : SKT_SPELL_STATES[n].line)}.${more}</div>`;
    }).join('');
  },
  // A Wisdom save a note asks for on this turn: rolled here, or as it fell
  // at the table. `was`: this turn's answer, { k, ok }.
  _noteSave(c, what, dc, was, fail, pass){
    const b = (o, l, p) => `<button class="btn small${p ? ' primary' : ''}" data-tv="notesave" data-k="${what}" data-id="${esc(c.id)}" data-o="${o}">${l}</button>`;
    return was && was.k === this._turnKey() ? ` <b>${was.ok ? 'Saved' : 'Failed'}${was.how ? ' (' + esc(was.how) + ')' : ''}: ${esc(was.ok ? pass : fail)}.</b>${what === 'sanct' ? ' ' + b('again', 'Another attack') : ''}`
      : ` <span class="tv-confroll">${b('roll', 'Roll the Wisdom save, DC ' + (+dc || ''), true)}${b('pass', 'Saved')}${b('fail', 'Failed')}</span>`;
  },
  // Sanctuary on the creature this one means to attack: a Wisdom save first.
  _sanctNote(c){
    const t = this._armed && c.id === state.activeCombatantId ? this._order().find(x => x.id === this._armed) : null, tm = t && this._hasCond(t, 'sanctuary') ? (t.condTimers || {}).Sanctuary || {} : null;
    if (!tm || t.id === c.id || this._sideOf(t) === this._sideOf(c)) return '';
    return `<div class="tv-incap tv-state" role="note">⚠ <b>${esc(t.name)}</b> is under <b>Sanctuary</b>: a save before an attack or a harmful spell at them.${this._noteSave(c, 'sanct', tm.dc, c.sanct && c.sanct.at === t.id ? c.sanct : null, 'another target, or the attack or spell is lost', 'the attack can go ahead')}</div>`;
  },
  _noteSaveAct(id, what, o){
    const c = this._order().find(x => x.id === id), C = panelDefs.combat, t = what === 'sanct' ? this._order().find(x => x.id === this._armed) : null; if (!c || (what === 'sanct' && !t)) return;
    const key = what === 'sanct' ? 'sanct' : 'cursed'; if (o === 'again'){ c[key] = null; return this._render(); }
    const dc = what === 'sanct' ? +((t.condTimers || {}).Sanctuary || {}).dc || 13 : +(sktCurseOf(c) || {}).cdc || 13;
    this._snapshot(c.name + ' · ' + (t ? 'Sanctuary' : 'Bestow Curse'));
    const r = o === 'roll' ? C.rollSave(c, 'wis', dc, { spell: true }) : null, ok = r ? !!r.passed : o === 'pass', how = r ? (r.auto ? r.detail : r.total + ' vs DC ' + dc) : '';
    c[key] = Object.assign({ k: this._turnKey(), ok, how }, t ? { at: t.id } : {});
    const line = `<strong>${esc(c.name)}</strong> ${ok ? 'saves' : 'fails'} against ${t ? esc(t.name) + '’s Sanctuary' : 'the curse'}${how ? ' <span class="dim">(' + esc(how) + ')</span>' : ''}`;
    this._log.unshift(line); this._setResult(line + '.', true); save(); this._render();
  },
  _confRoll(id, typed){
    const c = this._order().find(x => x.id === id); if (!c) return;
    const n = typed != null ? Math.floor(+typed) : this._d(10); if (!(n >= 1 && n <= 10)) return;
    this._snapshot(c.name + ' · Confusion');
    c.confused = { k: this._turnKey(), n, dir: n === 1 ? ['north', 'east', 'south', 'west'][this._d(4) - 1] : '' };
    const line = `<strong>${esc(c.name)}</strong> — Confused, a ${n}: ${esc(sktConfusionRow(n))}${c.confused.dir ? ' (' + c.confused.dir + ')' : ''}`;
    this._log.unshift(line); this._setResult(line + '.', true); save(); this._render();
  },
  // Held by something that says how to get free of it: the check, its action.
  _freeWhat(c, k){
    const f = ((c.condTimers || {})[k] || {}).free; if (!f) return null;
    const AB = { str: 'Strength', dex: 'Dexterity' }, l = f.ab.map(ab => { const skill = f.skill ? (ab === 'str' ? 'athletics' : 'acrobatics') : ''; return { ab, skill, name: AB[ab] + (skill ? ' (' + skill.charAt(0).toUpperCase() + skill.slice(1) + ')' : ''), bonus: this._skillBonus(c, skill, ab) }; });
    return { dc: +f.dc || 10, best: l.slice().sort((a, b) => b.bonus - a.bonus)[0], say: l.map(x => x.name).join(' or ') };
  },
  _freeNote(c){
    return Object.keys(c.condTimers || {}).filter(k => this._hasCond(c, k.toLowerCase())).map(k => ({ k, f: this._freeWhat(c, k) })).filter(x => x.f).map(({ k, f }) =>
      `<div class="tv-incap tv-state" role="note">⚠ <b>${esc(k)}</b>: its action can break free, a DC ${f.dc} ${esc(f.say)} check. <span class="tv-confroll"><button class="btn small primary" data-tv="breakfree" data-id="${esc(c.id)}" data-k="${esc(k)}"${this._incap(c) ? ' disabled' : ''}>Break free</button></span></div>`).join('');
  },
  async _breakFree(id, k, typed){
    let c = this._order().find(x => x.id === id), f = c && this._freeWhat(c, k); if (!f || this._incap(c)) return false;
    const b = f.best, sg = (b.bonus < 0 ? '−' : '+') + Math.abs(b.bonus); let total = typeof typed === 'number' ? typed : null, detail = '';
    if (total == null && c.isPC && typed !== 'roll' && typeof showConfirm === 'function'){
      const v = await showConfirm(c.name + ' tries to break free: a DC ' + f.dc + ' ' + f.say + ' check, with its action.', { title: 'Break free', confirmLabel: 'Check', input: { label: 'Their check total (blank: roll ' + b.name + ' ' + sg + ')', min: -10, max: 60 } });
      if (v === false) return false;
      if (typeof v === 'number') total = v;
      c = this._order().find(x => x.id === id); if (!c || !this._freeWhat(c, k)) return false;
    }
    this._snapshot(c.name + ' · Break free');
    if (total == null){ const r = this._rollCheck(c, b.skill || (b.ab === 'str' ? 'strength' : 'dexterity'), b.bonus); total = r.total; detail = b.name + ' ' + r.detail; }
    this._spend(c, 'actionUsed');
    const made = total >= f.dc; if (made) panelDefs.combat._removeCond(state.combatants.findIndex(x => x.id === id), k);
    else if (k === 'Trapped') panelDefs.combat._applyHpDelta(state.combatants.findIndex(x => x.id === id), -1, 'piercing');   // (the jaws)
    const line = `<strong>${esc(c.name)}</strong> tries to break free — <strong>${total}</strong>${detail ? ' <span class="dim">(' + esc(detail) + ')</span>' : ''} vs DC ${f.dc} — ${made ? 'no longer ' + esc(k.toLowerCase()) : 'still ' + esc(k.toLowerCase()) + (k === 'Trapped' ? ', and the jaws cost it 1 hit point' : '')}`;
    this._log.unshift(line); this._setResult(line + '.', true); save(); panelDefs.combat?._render?.(); if (c.isPC) panelDefs.party?._render?.(); this._render(); return made;
  },
  _incapNote(c){ return this._freeNote(c) + this._sanctNote(c) + this._stateNote(c) + this._incapNote0(c); },
  _incapNote0(c){
    if (!this._incap(c) && this._surprisedNow(c))
      return `<div class="tv-incap" role="note">⚠ Surprised — ${esc(c.name)} can’t move or take an action this turn, or a reaction until it ends</div>`;
    return this._incap(c)
      ? `<div class="tv-incap" role="note">⚠ ${esc(this._INCAP.filter(n => this._hasCond(c, n)).map(n => n.charAt(0).toUpperCase() + n.slice(1)).join(', '))} — ${esc(c.name)} can’t take actions or reactions</div>` : '';
  },
  // A ranged attack with an enemy within 5 ft who can see you (and isn't
  // incapacitated): disadvantage. The nearest such enemy, or null.
  _rangedThreat(attacker){
    if (!attacker || !sktRuleOn('range')) return null;
    return this._order().find(o => o !== attacker && this._sideOf(o) !== this._sideOf(attacker) && (o.hp || 0) > 0 && !this._incap(o)
      && !this._hasCond(o, 'blinded') && (f => f != null && f <= 5)(this._ftBetween(o, attacker))) || null;
  },
  // A character's attack that is ranged: a weapon with ammunition, or a
  // spell attack the spell says is ranged (Fire Bolt, not Shocking Grasp).
  // "30/120" → [30, 120]; "60" → [60, 60].
  _rangePair(v){ const m = /^(\d+)(?:\/(\d+))?/.exec(String(v == null ? '' : v)); return m ? [+m[1], +(m[2] || m[1])] : null; },
  // A spell's range in feet from its rules entry: 0 for touch, null for
  // self, sight and the rest.
  _spellFeet(name){
    if (typeof _sktRulesReady === 'undefined' || typeof sktRulesSpell !== 'function') return null;
    for (const ed of ['2024', '2014']){
      const R = _sktRulesReady[ed]; if (!R) continue;
      const s = sktRulesSpell(R, name); if (!s) continue;
      const d = s.range && s.range.distance;
      return d && d.type === 'feet' ? +d.amount || null : d && d.type === 'touch' ? 0 : null;
    }
    return null;
  },
  // Can this attack reach that target from where the two stand? null when it
  // can (or the map can't say), { dis } at long range — disadvantage — and
  // { out } past its reach or its range. Every attack used to roll at any
  // distance: a greataxe across the room, a javelin at 100 ft with no
  // disadvantage.
  _rangeCheck(c, t, a){
    if (!c || !t || !a || a.save || a.feature || a.toHit === 'auto') return null;
    const ft = this._ftBetween(c, t); if (ft == null) return null;
    let reach = null, rng = null;
    if (a.pc){
      const props = a.props || [];
      if (a.spell){
        const f = this._spellFeet(a.sheetName || a.name);
        if (f == null) return null;
        if (f === 0) reach = 5; else rng = [f, f];
      } else {
        if (!a.ranged || props.includes('T')) reach = a.reachFt || (props.includes('R') ? 10 : 5);
        rng = this._rangePair(a.rangeText);
        if (reach == null && !rng) return null;
      }
    } else {
      reach = a.reach != null ? a.reach : null; rng = a.range || null;
      if (reach == null && !rng) return null;
    }
    if (reach != null && ft <= reach) return null;
    if (rng){
      if (ft <= rng[0]) return null;
      if (ft <= rng[1]) return sktRuleOn('range') ? { dis: 'long range, ' + ft + ' ft', ft } : null;
      return { out: ft + ' ft away — its range is ' + (rng[1] > rng[0] ? rng[0] + '/' + rng[1] : rng[0]) + ' ft', ft };
    }
    return { out: ft + ' ft away — its reach is ' + reach + ' ft', ft };
  },
  // A melee weapon thrown (a dagger, a handaxe, a javelin, Psychic Blades):
  // its target past its reach and within its range. A ranged attack, though
  // not a ranged weapon (Sneak Attack still wants it finesse). A throw at a
  // creature 20 ft off was a melee swing: no disadvantage with a foe beside
  // the thrower, a 2014 smite on it.
  _thrownAt(c, t, a){
    if (!a || !a.pc || a.spell || a.ranged || !(a.props || []).includes('T')) return false;
    const ft = this._ftBetween(c, t), rng = this._rangePair(a.rangeText);
    return ft != null && !!rng && ft > ((a.props || []).includes('R') ? 10 : 5) && ft <= rng[1];
  },
  _pcRanged(row, sheetRow){
    // A ranged weapon: one with ammunition, or a dart's or a net's throw —
    // a ranged weapon too, not a melee one thrown. A dart was a melee attack.
    if (((sheetRow && sheetRow.props) || []).includes('A') || (sheetRow && sheetRow.ranged)) return true;
    if (!row.spell || typeof _sktRulesReady === 'undefined' || typeof sktRulesSpell !== 'function') return false;
    for (const ed of ['2024', '2014']){
      const R = _sktRulesReady[ed]; if (!R) continue;
      const s = sktRulesSpell(R, sheetRow ? sheetRow.name : row.name);
      if (s && (s.spellAttack || []).length) return (s.spellAttack || []).includes('R');
    }
    return false;
  },

  _reachOf(c){
    // A character: 10 ft with a reach weapon (glaive, halberd, whip), and a
    // Path of the Giant barbarian's Giant Stature adds 5 while raging. It
    // was 5 for everyone, so walking away from Ulrick's 10 ft never provoked.
    if (c.isPC){
      const p = this._partyOf(c), sh = (p && p.sheet) || {};
      let reach = (sh.attacks || []).some(a => (a.props || []).includes('R')) ? 10 : 5;
      if (p && p.rage && (sh.featureList || []).some(f => /^Giant.s Havoc$/.test(f.name) && !f.info)) reach += 5;
      return reach;
    }
    const entry = this._entryOf(c);
    const raw = entry && entry._raw;
    // Read off the creature's own melee actions rather than assumed, so a
    // giant with a 10 ft reach provokes from 10 ft. Straight out of the action
    // text, which is where the number actually lives.
    let reach = 5;
    if (raw){
      const text = JSON.stringify(raw.actions || raw.action || '');
      const re = /reach (\d+) ?ft/gi;
      let m;
      while ((m = re.exec(text))) reach = Math.max(reach, parseInt(m[1], 10));
    }
    return reach;
  },
  // Was `c.isPC ? party : foe`, which made a sheet-backed enemy provoke
  // opportunity attacks from its own allies and none from the party.
  _sideOf(c){ return sktSideOf(c); },
  // The guardian whose Ancestral Protectors mark `c`, while it still rages
  // and stands: { id, name }, or null.
  _ancestralOn(c){
    const m = c && c.ancestral; if (!m) return null;
    const g = this._order().find(x => x.id === m.by), gp = g ? this._partyOf(g) : null;
    return g && gp && gp.rage && (g.hp || 0) > 0 ? { id: g.id, name: g.name } : null;
  },

  // ─── Who can react to this ────────────────────────────────────────────────
  _gatherReactions(o){
    const rows = [];
    this._order().forEach(c => {
      if ((c.hp || 0) <= 0) return;
      // Stunned, paralyzed, unconscious…: no reactions at all (nor surprised, 2014).
      if (this._incap(c) || this._surprisedNow(c)) return;
      if (o.attackerId && c.id === o.attackerId) return;    // not the one swinging
      const isTarget = c.id === o.target.id;
      // Answering for someone else is coming to their aid: their side only.
      // Zindle's Silvery Barbs was asked for on his own party's hits — a
      // prompt on his phone every time Zoey stabbed something.
      if (!isTarget && this._sideOf(c) !== this._sideOf(o.target)) return;
      this._reactionsFor(c).forEach(r => {
        // (spent its reaction: only what isn't one — Lucky)
        if (c.reactionUsed && !r.noReaction) return;
        // Only things with mechanics or an explicit hit trigger. Opportunity
        // Attack shouldn't appear every time someone is punched.
        const ctr = r.counter && this._counterAi(c, r.counter) >= 0 ? r.counter : null;
        if (!r.when && !ctr &&
            !/hits you|hit by an attack|takes damage|makes an attack roll|suffers a critical/i.test(r.note || '')) return;
        // (a strike back: a hit sets it off, or a miss, or either; and from
        // within its feet of it, when the map knows)
        if (ctr && !r.when && (ctr.trig === 'hit' ? !o.hit : ctr.trig === 'miss' ? o.hit : false)) return;
        if (ctr && ctr.within && isTarget && (f => f != null && f > ctr.within)(this._ftBetween(c, this._order().find(x => x.id === o.attackerId)))) return;
        const ok = isTarget ? (r.scope === 'self' || r.scope === 'both')
                            : (r.scope === 'ally' || r.scope === 'both');
        if (!ok) return;
        if (r.when === 'damage' && !o.hit) return;          // nothing to reduce
        if (r.rangedOnly && !o.ranged) return;
        if (r.meleeOnly && o.ranged) return;
        // A saving throw is not an attack roll, so nothing that modifies one
        // can answer it. Absorb Elements still can, because it triggers on
        // taking the damage.
        if (o.save && r.when === 'tohit') return;
        if (r.onlyTypes && !r.onlyTypes.includes(String(o.type || '').toLowerCase())) return;
        let ft = 0;
        if (!isTarget){
          ft = this._feetBetween(c, o.target);
          // Not on the map is not "out of range" — the DM may not be using it.
          if (ft != null && r.range != null && ft > r.range) return;
        }
        rows.push({ who:c, r, ft, problem: this._costProblem(c, r) });
      });
    });
    return rows;
  },

  // ─── Render ───────────────────────────────────────────────────────────────
  _render(){
    const b = this._body; if (!b) return;
    panelDefs.combat?._releaseGrapples?.();
    this._sig = this._combatSig();
    // Re-read the map once per render rather than once per distance test:
    // _gatherReactions asks for the distance between every pair of creatures.
    this._mapCache = null; this._map();
    const order = this._order();

    if (!order.length){
      this._painted = {};
      b.innerHTML = `<div class="tv-root tv-root-empty">` + emptyState({
        icon:'i-combat',
        title:'No one is in the fight yet',
        hint:'Add combatants in the <strong>Combat Tracker</strong> — this panel runs whatever is in there, it doesn\'t keep its own list.',
      }) + `</div>`;
      return;
    }
    const c = this._active();
    this._rollRecharges(this._turnOf());   // at the start of THEIR turn, not when acted for

    // The SKELETON, written once. Everything inside it is filled by _paint,
    // which only touches a region whose markup actually changed.
    if (!b.querySelector('.tv-root') || b.querySelector('.tv-root-empty')){
      this._painted = {};
      b.innerHTML = `<div class="tv-root">
      <div class="tv-initbar">
        <div class="tv-init"></div>
        <div class="tv-init-tools"></div>
      </div>
      <div class="tv-addrow" hidden></div>
      <div class="tv-main">
        <div class="tv-actor">
          <div class="tv-headwrap"></div>
          <div class="tv-actbody"></div>
          <div class="tv-legendary"></div>
          <div class="tv-result" role="status" aria-live="polite"></div>
          <div class="tv-tail">
            <div class="tv-traits"></div>
            <div class="tv-log"></div>
          </div>
        </div>
        <div class="tv-side">
          ${this._renderMap()}
          <div class="tv-targets"></div>
          <div class="tv-adjust"></div>
        </div>
      </div>
      <div class="tv-pendingwrap"></div>
      <div class="tv-foot">
        <div class="tv-turnline"></div>
        <button class="btn primary tv-end" data-tv="end">End turn</button>
      </div>
    </div>`;
      const slot = b.querySelector('[data-tvmapslot]');
      if (slot) slot.replaceWith(this._mapEl());
      this._wire();
      this._freshSkeleton = true;
    }

    this._refreshMapChrome();
    const wrote = this._paint(c);
    this._scrollInit();
    this._placeTokens();
    this._freshSkeleton = false;
    return wrote;
  },

  // The strip scrolls, and whoever's turn it is stays in it: scrolled to when
  // the turn changes — not every render, so a DM reading further along keeps
  // their place. Ten creatures overflowed a 960px panel, and the one acting
  // could be off the end with nothing to say the order went on.
  _scrollInit(){
    const s = this._body && this._body.querySelector('.tv-init'); if (!s) return;
    const sr = s.getBoundingClientRect();
    // …and again when the strip changes width: narrowing the window left the
    // creature whose turn it is past the edge, its name out of sight.
    const cur = s.querySelector('.tv-pip.cur'), key = state.activeCombatantId + '|' + (this._editInit ? 1 : 0) + '|' + Math.round(sr.width);
    if (cur && sr.width > 0 && this._initScrolled !== key){
      this._initScrolled = key;
      const cr = cur.getBoundingClientRect();
      if (cr.left < sr.left || cr.right > sr.right) s.scrollLeft += (cr.left + cr.width / 2) - (sr.left + sr.width / 2);
    }
    this._initEdges(s);
  },
  // Each edge fades where more of the order is hidden past it.
  _initEdges(s){
    const more = s.scrollWidth - s.clientWidth;
    s.classList.toggle('more-l', more > 1 && s.scrollLeft > 1);
    s.classList.toggle('more-r', more > 1 && s.scrollLeft < more - 1);
  },

  _renderInit(){
    const order = this._order();
    const activeId = state.activeCombatantId;
    if (this._editInit){
      // A character's bonus is the party card's (and the sheet's) — the copy
      // taken when they joined the fight goes stale when it's changed after.
      const ib = c => { const p = c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
        return p && typeof p.init === 'number' ? p.init : (+c.initBonus || 0); };
      return order.map(c => `
        <span class="tv-pip edit ${c.id === activeId ? 'cur' : ''}">
          <input class="tv-init-in" type="number" data-tvinit="${esc(c.id)}" value="${c.initiative ?? 0}"
                 aria-label="${esc(c.name)} initiative">
          <span><span class="tv-pip-name">${esc(c.name)}</span><br>
          <span class="tv-pip-hp">${ib(c) >= 0 ? '+' : ''}${ib(c)} init</span></span>
          <button class="tv-pip-x" data-tv="rm" data-id="${esc(c.id)}"
                  title="Remove ${esc(c.name)} from the fight" aria-label="Remove ${esc(c.name)}">&times;</button>
        </span>`).join('');
    }
    let seenActive = false;
    return order.map(c => {
      const cur = c.id === activeId;
      if (cur) seenActive = true;
      const dead = (c.hp || 0) <= 0;
      return `<button class="tv-pip ${cur ? 'cur' : ''} ${!cur && !seenActive ? 'done' : ''} ${dead ? 'dead' : ''}"
                      data-tv="jump" data-id="${esc(c.id)}" aria-current="${cur}">
        <span class="tv-pip-init">${c.initiative ?? '–'}</span>
        <span><span class="tv-pip-name">${esc(c.name)}</span><br>
        <span class="tv-pip-hp">${c.hp ?? 0}/${c.hpMax || c.hp || 0}</span></span>
      </button>`;
    }).join('');
  },
  _renderInitTools(){
    return this._editInit
      ? `<button class="btn" data-tv="rollinit" title="Roll initiative for the monsters — players call their own out loud">Roll NPCs</button>
         <button class="btn primary" data-tv="initdone">Done</button>`
      : `<span class="tv-round">Round ${state.combatRound || 1}</span>${this._renderActAs()}
         <button class="btn" data-tv="initedit" title="Set initiative, add or remove combatants">Initiative</button>`;
  },
  _renderActAs(){
    const turn = this._turnOf();
    const as = this._actAs && this._order().find(c => c.id === this._actAs);
    if (as) return `<button class="btn tv-actas-back" data-tv="actas-end"
        title="Stop acting for ${esc(as.name)}">↩ Back to ${esc(turn ? turn.name : 'the turn')}</button>`;
    const others = this._order().filter(c => !turn || c.id !== turn.id);
    if (!others.length) return '';
    return `<select class="tv-in tv-actas" data-tvactas aria-label="Act as someone off their turn"
        title="Roll for someone off their turn (a readied attack, a legendary action) without moving the turn">
        <option value="">Act as…</option>${others.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>`;
  },
  // Adding to the fight is the Combat Tracker's, reached from here: the
  // shared monster picker (stat block and all), a party member who isn't in
  // yet, or a creature with no stat block. This row used to be its own
  // name / init / hp / ac form, which added monsters with no attacks.
  _renderAddRow(){
    const inFight = new Set(this._order().map(c => c.id));
    const missing = (state.party || []).map((p, i) => ({ p, i })).filter(x => sktWithParty(x.p) && !inFight.has(x.p.id));
    return `<div class="tv-init-add">
      <span class="tv-manual-l">Add</span>
      <button class="btn primary" data-tv="addmon">＋ Monsters…</button>
      ${missing.map(x => `<button class="btn" data-tv="addpc" data-pi="${x.i}">＋ ${esc(x.p.name)}</button>`).join('')}
      <button class="btn" data-tv="addother" title="A creature with no stat block — name, HP, AC">＋ Other…</button>
    </div>`;
  },

  // ─── Wild Shape ───────────────────────────────────────────────────────────
  // A wild-shaped druid IS the beast for the length of the form: damage lands
  // on the beast's pool (combat.js routes it there), the AC is the beast's,
  // and the actions are the beast's. The panel was showing the druid's HP, the
  // druid's AC and the druid's weapon list the whole time — every number on
  // the card was the wrong one.
  _wsOf(c){
    const p = this._partyOf(c);
    const ws = p && p.wildshape;
    return (ws && ws.name) ? ws : null;
  },
  // The beast's stat block, for actions/speed/senses. Only name/slug/hp/ac are
  // snapshotted onto the character — the rest is looked up, exactly as the
  // Party panel's overlay does, and absent until the dataset has loaded.
  _wsRaw(ws){
    if (!ws || !ws.slug) return null;
    if (typeof _5eData === 'undefined' || !Array.isArray(_5eData)) return null;
    const e = _5eData.find(d => d.cat === 'monster' && d._slug === ws.slug);
    return (e && e._raw) || null;
  },

  _renderActorHead(c){
    const p = this._partyOf(c);
    const entry = this._entryOf(c);
    const ws = this._wsOf(c);
    const sub = ws ? `${sktFormWord(ws)} · ${ws.name}${ws.cr != null ? ' · CR ' + ws.cr : ''}`
              : p ? (typeof csClassLine === 'function' ? csClassLine(p) : [p.cls, p.subclass, p.level ? 'level ' + p.level : ''].filter(Boolean).join(' · '))
                  : (entry && entry.meta) || (c.isPC ? 'Player character' : 'No stat block');
    const conds = (c.conditions || []).map(x => `<span class="tv-cond">${esc(x)}</span>`).join('');
    const res = p && Array.isArray(p.resources) ? p.resources.map(r => {
      const max = Math.max(0, Math.min(20, r.max || 0));
      let pips = '';
      for (let i = 0; i < max; i++) pips += `<span class="tv-pip-o ${i < r.current ? '' : 'off'}"></span>`;
      return `<span class="tv-res-i">${esc(sktResLabel(p, r.name))}<span class="tv-pips">${pips}</span></span>`;
    }).join('') : '';
    const rx = this._reactionsFor(c);
    const own = rx.filter(r => r.from !== 'always');
    const rxHtml = !own.length ? '' :
      `<span class="tv-rx-l">Reactions</span>` + own.map(r =>
        `<span class="tv-rx ${c.reactionUsed ? 'spent' : ''} ${r.when ? 'hit' : ''}"
               title="${esc(r.note || '')}">${esc(r.name)}<span class="tv-rx-src">${esc(r.from)}${r.lvl ? ' L' + r.lvl : ''}${
          r.scope === 'ally' ? ' · ally' : r.scope === 'both' ? ' · either' : ''}</span></span>`).join('');
    // Anything the reaction row already offers is dropped here. Slow Fall is
    // in the rules table AND on the sheet, and showing it twice in two rows
    // that behave differently reads as a bug even though both are right.
    const rxNames = new Set(rx.map(r => String(r.name).toLowerCase()));
    const acts = this._activationsFor(c)
      .filter(a => !(String(a.action).toLowerCase() === 'reaction'
                     && rxNames.has(String(a.name).toLowerCase())));
    // Collapsed by default. Fifteen options is four rows of chips above the
    // attack list, which pushed the actual turn off the top of the panel.
    const open = this._actsOpen();
    const sel = (this._actMenu && this._actMenu.id === c.id)
      ? acts.find(a => a.i === this._actMenu.i) : null;
    const actHtml = !acts.length ? '' : `
      <button class="tv-feats-h" data-tv="actsopen" aria-expanded="${open ? 'true' : 'false'}"
        >${open ? '▾' : '▸'} Features <span class="tv-feats-n">${acts.length}</span></button>
      ${open ? `<div class="tv-featlist">${acts.map(a => {
        const problem = this._actProblem(c, a);
        return `<button class="tv-feat ${problem ? 'spent' : ''} ${sel === a ? 'on' : ''}"
             data-tv="actpick" data-id="${esc(c.id)}" data-i="${a.i}"
             title="${esc(this._actTip(a))}"
             >${esc(a.name)}<span class="tv-rx-src">${esc(this._actShort(a))}</span></button>`;
      }).join('')}</div>` : ''}
      ${sel ? this._renderActDetail(c, sel) : ''}`;
    // Their picture, as the tracker's row and the party card have it (a
    // character's portrait, a monster's art); the first letter when there's
    // none. Kael was a "K" here beside his portrait everywhere else.
    const pic = (() => {
      const pc0 = c.isPC ? (state.party || []).find(x => x.id === c.id) : null;
      const src = String(c.portrait || (pc0 && typeof sktPcIcon === 'function' ? sktPcIcon(pc0) : '') || '');
      return /^(data:image\/|img\/|https?:\/\/)/.test(src) && typeof renderIcon === 'function' ? renderIcon(src, c.name) : '';
    })();
    return `<div class="tv-actor-head">
        <div class="tv-avatar${pic ? ' has-pic' : ''}">${pic || esc(String(c.name || '?').trim().charAt(0).toUpperCase())}</div>
        <div class="tv-actor-id">
          <div class="tv-actor-name">${esc(c.name)}</div>
          <div class="tv-actor-sub">${esc(sub)}</div>
          ${p && typeof openCharSheet === 'function' ? `<div class="tv-sheetlinks">
            <button class="btn small" data-tv="sheet" data-id="${esc(p.id)}" title="${esc(p.name)}'s character sheet">${ICO('i-scroll')}Sheet</button>
            ${((p.sheet || {}).spells || []).length ? `<button class="btn small" data-tv="sheet" data-id="${esc(p.id)}" data-tab="spells" title="Cast from ${esc(p.name)}'s spells — a save spell comes back here to run, its damage to apply">Spells</button>` : ''}
          </div>` : ''}
        </div>
        <div class="tv-vitals">
          <div class="tv-vital"><div class="l">${ws ? 'BEAST HP' : 'HP'}</div><div class="v">${
            ws ? `${ws.hp ?? '–'}<span class="tv-temp" title="${esc(p.name)}'s own hit points — the form drops back to these when the beast reaches 0">${p.hp ?? '–'} ${esc(String(p.cls || 'druid'))}</span>`
               : `${c.hp ?? '–'}${this._tempOf(c) > 0 ? `<span class="tv-temp" title="Temporary HP — absorbs damage first">+${this._tempOf(c)}</span>` : ''}`
          }</div></div>
          <div class="tv-vital"><div class="l">AC</div><div class="v">${sktAcOf(c) ?? '–'}</div></div>
        </div>
      </div>
      ${conds ? `<div class="tv-conds">${conds}</div>` : ''}
      ${rxHtml ? `<div class="tv-rxlist">${rxHtml}</div>` : ''}
      ${actHtml ? `<div class="tv-feats">${actHtml}</div>` : ''}
      ${res ? `<div class="tv-res">${res}</div>` : ''}`;
  },

  // A creature's attacks: the parsed stat block for a monster, the imported
  // sheet's weapon rows for a PC. Neither is invented here — both come from
  // the same places the rest of the app reads them.
  _attacksFor(c){
    if (c.isPC){
      // In a beast's body you make the beast's attacks, not the druid's. The
      // stat block goes through the same Attack Runner parse a monster's does,
      // so a Bite is rollable here exactly like an ogre's Greatclub.
      const ws = this._wsOf(c);
      if (ws){
        const raw = this._wsRaw(ws);
        const parsed = (raw && panelDefs.attacks) ? (panelDefs.attacks._parsed(raw).attacks || []) : [];
        // Fall back to the druid's own list rather than an empty panel when
        // the beast has no slug or the dataset hasn't loaded yet.
        if (parsed.length) return parsed;
      }
      const p = this._partyOf(c);
      const rows = (p && p.sheet && Array.isArray(p.sheet.attacks)) ? p.sheet.attacks : [];
      const pcRows = rows.filter(a => a && a.name).map(a => {
        const row = {
          name: typeof sktAtkLabel === 'function' ? sktAtkLabel(a) : a.name, pc: true, str: !!a.str, spell: !!a.spell,
          mastery: typeof sktMasteryOf === 'function' ? sktMasteryOf(p, a) : (a.mastery || ''),
          masteryText: typeof sktMasteryText === 'function' && typeof sktMasteryOf === 'function' ? sktMasteryText(p, a, sktMasteryOf(p, a)) : '',
          bonus: parseInt(String(a.atkBonus || '').replace(/[^\d+-]/g, ''), 10) || 0,
          dmgText: typeof sktSpellTyped === 'function' ? sktSpellTyped(p, a, a.damage) : a.damage || '',
          // A magic weapon or a spell: past "nonmagical" resistance.
          magical: !!(a.magic || a.spell),
          // (its properties, where the sheet has them: Sneak Attack wants finesse or range)
          props: Array.isArray(a.props) ? a.props.slice() : null,
          // The other light weapon's attack: a Bonus Action (two-weapon fighting).
          offhand: !!a.offhand,
          // An attack the sheet names a Bonus Action (a Soulknife's second
          // psychic blade).
          bonusAction: /\(bonus action\)\s*$/i.test(String(a.name || '')),
          // (a reach of its own: the Astral Arms' 10 ft)
          reachFt: +a.reach || null,
        };
        row.ranged = this._pcRanged(row, a);
        // Its range as the sheet has it ("30/120"), and its own name — for a
        // spell, where the range is read from the rules.
        row.rangeText = a.range || null; row.sheetName = a.name;
        // Eldritch Blast's beams ("1d10+4 force ×2 beams"): the damage is one
        // beam's, and the count is how many attacks. Rolled as one attack with
        // "force ×2 beams" for its type, the second beam never happened.
        const bm = /\s*×\s*(\d+)\s*beams?\s*$/i.exec(row.dmgText);
        if (bm){ row.beams = +bm[1]; row.dmgText = row.dmgText.slice(0, bm.index); }
        // Crossbow Expert: no disadvantage for being close (2014: any ranged
        // weapon; 2024: a crossbow — the line drawn here is "a weapon").
        row.closeOk = !row.spell && ((p.sheet.featureList || []).some(f => /^Crossbow Expert$/i.test(f && f.name)) || (p.feats || []).some(f => /crossbow expert/i.test(String(f && (f.name || f)))));
        // Sharpshooter: no disadvantage at long range with a ranged weapon,
        // and (2024) none for an enemy beside you. The cover it ignores was
        // read; these two weren't.
        row.sharp = !row.spell && !!row.ranged && (p.sheet.featureList || []).some(f => f && f.name === 'Sharpshooter' && !f.info);
        if (row.sharp && ((p.build && p.build.edition) || p.rules || '2024') !== '2014') row.closeOk = true;
        // Ray of Frost's hit: "its Speed is reduced by 10 feet until the start
        // of your next turn" (the Slow mastery's own mark). Only its damage
        // was dealt.
        if (row.spell){
          const R0 = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[this._edOf(c)];
          const s0 = R0 && typeof sktRulesSpell === 'function' ? sktRulesSpell(R0, a.name) : null;
          if (s0 && /\bspeed is reduced by 10 feet until the start of your next turn\b/i.test(JSON.stringify(s0.entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'))) row.hitSlow = true;
          // Shocking Grasp's: "the target can't take reactions until the start of its
          // next turn" (2024: "can't make Opportunity Attacks").
          { const rx = s0 && /\bcan[’']t (take reactions|make opportunity attacks?) until the start of its next turn\b/i.exec(JSON.stringify(s0.entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1')); if (rx) row.stopRx = /^take/i.test(rx[1]) ? 'No reactions' : 'No opportunity attacks'; }
          // Starry Wisp's: "Until the end of your next turn, the target emits
          // Dim Light ... and can't benefit from the Invisible condition."
          if (s0 && /\bnext attack roll made against (?:it|this target) before the end of your next turn has advantage\b/i.test(JSON.stringify(s0.entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'))) row.advHit = 'end';
          { const nh = s0 && sktNoHealOf(JSON.stringify(s0.entries || [])); if (nh && nh.dur) row.noHeal = nh.dur; }
          if (s0 && /\bcan[’']t benefit from the invisible condition\b/i.test(JSON.stringify(s0.entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'))) row.hitOutline = true;
        }
        // A cantrip the target saves against (Vicious Mockery: "DC 15 WIS")
        // read as "+15 to hit". It's a save: the target fails or makes it.
        const dc = /^DC\s*(\d+)\s*([A-Za-z]{3})?/.exec(String(a.atkBonus || ''));
        if (dc){
          const d = /^(\d+)d(\d+)(?:\s*([+-])\s*(\d+))?\s*([a-z]+)?/i.exec(String(a.damage || ''));
          const avg = d ? Math.floor(+d[1] * (+d[2] + 1) / 2 + (d[4] ? (d[3] === '-' ? -1 : 1) * +d[4] : 0)) : 0;
          row.save = { dc: +dc[1], ability: (dc[2] || 'DEX').toUpperCase(), half: false };
          // Vicious Mockery's rider: on a failed save, "Disadvantage on the next
          // attack roll it makes before the end of its next turn" (c.mocked).
          // Only its damage was dealt.
          const RR = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[this._edOf(c)];
          const sp = RR && typeof sktRulesSpell === 'function' ? sktRulesSpell(RR, a.name) : null;
          if (sp && /\bDisadvantage on the next attack roll it makes before the end of its next turn\b/i.test(JSON.stringify(sp.entries || []).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'))) row.failDis = true;
          row.parts = d ? [{ dice: d[1] + 'd' + d[2] + (d[4] ? d[3] + d[4] : ''), type: d[5] || '', avg }] : [];
        }
        return row;
      });
      return pcRows.concat(this._featureAttackRows(p));
    }
    const entry = this._entryOf(c);
    const raw = entry && entry._raw;
    if (!raw || !panelDefs.attacks) return [];
    // Its Spellcasting's damaging spells after its actions, so the indexes a
    // Multiattack plan holds are untouched.
    // Then its lair's effects (spent from the Lair bar, not listed as actions).
    // A spell it's concentrating on that comes again for an action (Call
    // Lightning's next bolt): no use spent, and the Bonus Action where that's
    // what it takes. It was "used up" after the cast.
    const spells = this._spellRowsFor(entry, raw).map(a => a.again && c.concentration === a.spellName
      ? Object.assign({}, a, { uses: 0, slotLevel: 0, slotMax: 0, bonusAction: a.again === 'Bonus Action', againNow: true }) : a);
    return this._summonAttacks(c, panelDefs.attacks._parsed(raw).attacks || []).concat(spells, this._lairRowsFor(raw));
  },
  // A feature's own attack, as a row of its own: a Stars druid's Archer ("you
  // can make a ranged spell attack… Radiant damage equal to 1d8 plus your
  // Wisdom modifier"), its Bonus Action. Using the feature spent the Bonus
  // Action and made no attack. Its spell attack modifier is the sheet's.
  _featureAttackRows(p){
    const sh = (p && p.sheet) || {}, out = [], AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
    const atk = parseInt(String(sh.spellAtkBonus || '').replace(/[^\d+-]/g, ''), 10);
    if (!(atk >= -5)) return out;
    (typeof sktShownActivations === 'function' ? sktShownActivations(sh.activations || []) : (sh.activations || [])).forEach(a => {
      const f = (sh.featureList || []).find(x => x && (x.name === a.name || x.name === a.feature));
      const t = String(a.desc || '') + ' ' + String((f && f.text) || '');
      if (!a || !/\bmake a (ranged|melee) spell attack\b/i.test(t)) return;
      const m = /(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage equal to (\d*d\d+) plus your (\w+) modifier/i.exec(t);
      if (!m || !AB[m[3].toLowerCase()] || out.some(r => r.name === a.name)) return;
      const md = Math.floor((((p.abilities || {})[AB[m[3].toLowerCase()]] || 10) - 10) / 2);
      out.push({ name: a.name, pc: true, spell: true, str: false, mastery: '', masteryText: '', bonus: atk,
        dmgText: m[2] + (md ? (md > 0 ? '+' : '') + md : '') + ' ' + m[1].toLowerCase(), magical: true, props: null, offhand: false,
        bonusAction: a.action === 'Bonus Action', ranged: /ranged/i.test(/\bmake a (ranged|melee) spell attack/i.exec(t)[1]), closeOk: false, feature: true });
    });
    return out;
  },
  // A monster's spells as rows (sktMonsterSpellRows), from the rules data of
  // its edition — loaded on first need, the panel drawn again once it is.
  _spellRowCache: new WeakMap(),
  _spellRowsFor(entry, raw){
    if (!raw || typeof sktMonsterSpellRows !== 'function') return [];
    const hit = this._spellRowCache.get(raw);
    if (hit) return hit;
    if (!/spellcasting/i.test(JSON.stringify([].concat(raw.special_abilities || [], raw.actions || [], raw.bonus_actions || []).map(a => a && a.name)))
        && !(raw.legendary_actions || []).some(la => /\bcasts?\s+(?:the\s+)?[A-Z]/.test(String((la && la.desc) || '')))){ this._spellRowCache.set(raw, []); return []; }
    const ed = typeof SKT_2024_ERA !== 'undefined' && SKT_2024_ERA.has((entry && entry._source) || raw._source) ? '2024' : '2014';
    const R = typeof _sktRulesReady !== 'undefined' ? _sktRulesReady[ed] : null;
    if (!R){ if (typeof sktRulesLoad === 'function') sktRulesLoad(ed).then(() => this._body && this._render(), () => {}); return []; }
    const rows = sktMonsterSpellRows(raw, R);
    // A legendary action that casts a spell not on its list — a 2024 white
    // dragon's Frightful Presence ("casts Fear… (spell save DC 14)"), a
    // lich's Frightening Gaze, a vampire's Beguile ("casts Command"): that
    // spell as the legendary action's own row, at the DC its text gives (or
    // its Spellcasting's). It ran nothing.
    const sc0 = typeof sktMonsterSpellcasting === 'function' ? sktMonsterSpellcasting(raw) : null;
    (raw.legendary_actions || []).forEach(la => {
      const t = String((la && la.desc) || ''), m0 = /\bcasts?\s+(?:the\s+)?([A-Z][\w'’]*(?:\s+[\w'’]+){0,3})/.exec(t);
      if (!m0) return;
      // The longest run of words that names a spell: "Stinking cloud",
      // "Phantasmal killer" (older blocks lowercase the rest), "Fear".
      const ws = m0[1].split(/\s+/);
      let m = null;
      for (let k = ws.length; k > 0 && !m; k--){ const nm = ws.slice(0, k).join(' '); const s = typeof sktRulesSpell === 'function' ? sktRulesSpell(R, nm) : null; if (s) m = [null, s.name]; }
      if (!m) return;
      const dc = (/spell save DC\s*(\d+)/i.exec(t) || [])[1] || (sc0 && sc0.dc);
      if (!dc || rows.some(r => r.spellName === m[1] && r.group !== 'legendary')) return;
      const at = /\(level\s+(\d+)\s+version\)/i.exec(t);
      const synth = { challenge_rating: raw.challenge_rating, special_abilities: [{ name: 'Spellcasting', desc: 'spell save DC ' + dc + '\nAt will: ' + m[1] + (at ? ' (level ' + at[1] + ' version)' : '') }] };
      const r = sktMonsterSpellRows(synth, R)[0];
      if (r) rows.push(Object.assign(r, { name: String(la.name || m[1]), group: 'legendary', legendarySpell: true }));
    });
    // An action or Bonus Action of its own that casts a spell — a 2024
    // cultist fanatic's "Spiritual Weapon (2/Day). The cultist casts the
    // Spiritual Weapon spell, using the same spellcasting ability as
    // Spellcasting": that spell's row, at its Spellcasting's DC and attack,
    // its uses from the name. It had none: the weapon never swung.
    [['actions', false], ['bonus_actions', true]].forEach(([key, bonus]) => (raw[key] || []).forEach(x => {
      const nm0 = String((x && x.name) || ''), t = String((x && x.desc) || '');
      if (!sc0 || /spellcasting/i.test(nm0)) return;
      const m0 = /\bcasts?\s+(?:the\s+)?([A-Z][\w'’]*(?:\s+[\w'’]+){0,3})\s+spell\b/.exec(t);
      if (!m0) return;
      const s = typeof sktRulesSpell === 'function' ? sktRulesSpell(R, m0[1]) : null;
      if (!s || rows.some(r => r.spellName === s.name)) return;
      const per = /\((\d+)\/day\)/i.exec(nm0);
      const dc = (/spell save DC\s*(\d+)/i.exec(t) || [])[1] || sc0.dc, atk = sc0.atk != null ? sc0.atk : dc ? dc - 8 : null;
      const synth = { challenge_rating: raw.challenge_rating, special_abilities: [{ name: 'Spellcasting', desc: '(spell save DC ' + dc + (atk != null ? ', ' + (atk >= 0 ? '+' : '') + atk + ' to hit with spell attacks' : '') + ')\n' + (per ? per[1] + '/day' : 'At will') + ': ' + s.name }] };
      const r = sktMonsterSpellRows(synth, R)[0];
      if (r) rows.push(Object.assign(r, { name: s.name, bonusAction: bonus || r.bonusAction }));
    }));
    this._spellRowCache.set(raw, rows);
    return rows;
  },
  // A summoned spirit's attacks for the casting it came from (c.summon: the
  // spell's level, the caster's spell attack modifier and save DC): "Bonus
  // equals your spell attack modifier" and "1d8 + 4 + summonSpellLevel".
  _summonAttacks(c, list){
    const s = c && c.summon;
    if (!s) return list;
    const lv = +s.level || 0, atk = +s.atk || 0;
    const dice = d => sktSummonDice(d, lv);
    return list.map(a => {
      const b = Object.assign({}, a);
      if (b.toHit === '@spell') b.toHit = (atk >= 0 ? '+' : '') + atk;
      if (b.save && b.save.dc === '@spell') b.save = Object.assign({}, b.save, { dc: +s.dc || 13 });
      if (b.rider && b.rider.dc === '@spell') b.rider = Object.assign({}, b.rider, { dc: +s.dc || 13 });
      const fix = p => Object.assign({}, p, { dice: dice(p.dice), avg: /summon/i.test(p.dice) ? _sktDiceAvg(dice(p.dice)) : p.avg });
      if (b.parts) b.parts = b.parts.map(fix);
      if (b.alt) b.alt = b.alt.map(fix);
      return b;
    });
  },

  // The Multiattack sentence, and the plan it resolves to. Reuses the Attack
  // Runner's parse rather than a second one — about four in ten stat blocks
  // say "makes two melee attacks" and name nothing resolvable, and the two
  // panels have to agree about which those are.
  _multiOf(c){
    // A wild-shaped druid runs the beast's Multiattack if it has one — the
    // usual PC short-circuit would have hidden it.
    const ws = c.isPC ? this._wsOf(c) : null;
    if (c.isPC && !ws) return this._pcAttackOf(c);
    const raw = ws ? this._wsRaw(ws) : (this._entryOf(c) || {})._raw;
    if (!raw || !panelDefs.attacks) return null;
    const p = panelDefs.attacks._parsed(raw);
    if (!p.multi) return null;
    // A summoned spirit's attacks and count follow its casting; a hydra's
    // follow its heads, asked when it runs (`ask`).
    const attacks = ws ? p.attacks : this._summonAttacks(c, p.attacks);
    const co = p.multi.combo || {};
    return { text: p.multi.text, ask: co.ask ? { what: co.ask, n: +c.multiCount || co.dflt || 0 } : null,
             plan: panelDefs.attacks._plan({ multi: p.multi, attacks }, { summonLevel: c.summon && c.summon.level, count: c.multiCount }) };
  },

  // Extra Attack: a character's Attack action is two (three, four) attacks,
  // and runs as a Multiattack does — a target for each, each one any of their
  // weapons. Not a spell, the off-hand's attack or another Bonus Action one:
  // those aren't part of the Attack action.
  _pcAttackOf(c){
    const p = this._partyOf(c), n = Math.floor(+((p && p.sheet) || {}).attacksPerAction || 1);
    if (n < 2) return null;
    const list = this._attacksFor(c);
    const weapons = list.map((a, ai) => a.pc && !a.spell && !a.save && !a.offhand && !a.bonusAction && a.dmgText ? ai : -1).filter(ai => ai >= 0);
    if (!weapons.length) return null;
    // A cantrip in place of one of those attacks (a Valor bard's or a
    // Bladesinger's Extra Attack, a 2024 Eldritch Knight's War Magic): the
    // character's cantrips cast with an action are among the choices, one an
    // Attack action (_rollQueueStep). Only the weapons were offered.
    const R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[this._edOf(c)];
    const swap = (((p.sheet || {}).featureList) || []).some(f => f && !f.info && /\b(?:cast one of your cantrips (?:that has a casting time of an action )?in place of one of those attacks|replace one of the attacks with a casting of one of your \w+ cantrips)\b/i.test(String(f.text || '')));
    const cantrips = swap && R && typeof sktRulesSpell === 'function' ? list.map((a, ai) => {
      if (!a.pc || !a.spell || a.bonusAction) return -1;
      const s = sktRulesSpell(R, a.name), t = s && [].concat(s.time || [])[0];
      return s && +s.level === 0 && t && t.unit === 'action' ? ai : -1;
    }).filter(ai => ai >= 0) : [];
    const choice = weapons.concat(cantrips);
    const plan = [];
    for (let k = 0; k < n; k++) plan.push(Object.assign({ ai: choice[0], name: list[choice[0]].name }, choice.length > 1 ? { choice: choice.slice() } : {}));
    return { pc: true, n, text: n + ' attacks with each Attack action', ask: null, plan };
  },

  // The damage types THIS creature can actually deal, read off the same parse
  // the attack rows are drawn from, in the order the stat block lists them.
  // A dragon offers piercing and fire; a rogue offers whatever is on their
  // sheet. Everything else is still reachable below the divider — a DM
  // improvises, and a picker that refuses to say "radiant" because the ogre
  // has no radiant attack would be worse than the free-text box it replaces.
  _dmgTypesFor(c){
    const seen = [];
    const add = t => {
      const n = String(t || '').trim().toLowerCase();
      if (n && SKT_DAMAGE_TYPES.includes(n) && !seen.includes(n)) seen.push(n);
    };
    (this._attacksFor(c) || []).forEach(a => {
      (a.parts || []).forEach(p => add(p.type));
      // A PC's sheet attack carries its damage as free text ("1d8+3 slashing").
      if (a.dmgText){ const m = SKT_DMG_TYPE_RE.exec(String(a.dmgText).toLowerCase()); if (m) add(m[0]); }
    });
    return seen;
  },

  // Free text was the wrong control here: the value is compared against
  // c.resistances / c.immunities / c.vulnerabilities, so "Fire ", "slash" or a
  // typo silently skipped resistance maths and applied full damage with no
  // error anywhere. A select can only emit one of the thirteen.
  _dmgTypeSelect(c){
    const mine = this._dmgTypesFor(c);
    const rest = SKT_DAMAGE_TYPES.filter(t => !mine.includes(t));
    const opt = t => `<option value="${t}">${t}</option>`;
    return `<select class="tv-in wide" data-tvman="type" aria-label="Damage type">
      <option value="">type…</option>
      ${mine.length ? `<optgroup label="${esc(c.name)}">${mine.map(opt).join('')}</optgroup>` : ''}
      <optgroup label="${mine.length ? 'Other' : 'Damage type'}">${rest.map(opt).join('')}</optgroup>
    </select>`;
  },

  // ─── Class mechanics ──────────────────────────────────────────────────────
  // Rage and Wild Shape are turn decisions, and the Turn View could only point
  // at the Party panel for them — so running a barbarian meant leaving the
  // panel built for running a turn.
  //
  // The MARKUP is the Party panel's own _formsRow(), not a second copy: it
  // carries the level-scaled rage damage, the rounds-left counter and the
  // rules text in its tooltips, and a reimplementation here would be a second
  // thing to keep in step with the barbarian table. Clicks are delegated to
  // the same handlers, so the two surfaces cannot disagree about state.
  _renderClassRow(c){
    const p = this._partyOf(c);
    const P = panelDefs.party;
    if (!p) return '';
    const i = state.party.indexOf(p);
    if (i < 0) return '';
    let row = '';
    if (P && typeof P._formsRow === 'function'){ try { row = P._formsRow(p, i) || ''; } catch(e){ row = ''; } }
    const st = this._statePills(c, p) + this._cleaverPick(c, p);
    if (!row && !st) return '';          // nothing to switch on or off
    return `<div class="tv-classrow">${row}${st}</div>`;
  },
  // The switches on a character's sheet that a feature gives — Reckless
  // Attack, Bladesong, Innate Sorcery, Sacred Weapon, Hexblade's Curse — so
  // the turn can use them. Rage has the party card's own pill, and a spell's
  // switch is the spell, cast.
  _featureStates(p){
    return (((p && p.sheet) || {}).states || []).filter(s => s && s.key && !s.spell && s.key !== 'Rage');
  },
  _statePills(c, p){
    if (this._wsOf(c)) return '';
    const act = p.active || {};
    return this._featureStates(p).map(s => {
      const on = !!act[s.key];
      return `<button class="form-pill ${on ? 'state-on' : 'state-off'}" data-tv="state" data-id="${esc(c.id)}" data-k="${esc(s.key)}" aria-pressed="${on}"
        title="${esc(s.label + (s.desc ? ' — ' + s.desc : '') + (on ? ' Click to end it.' : ''))}">${esc(s.label)}${on ? ' <span class="form-pill-x">×</span>' : ''}</button>`;
    }).join('');
  },
  // A character's row's damage as it will land: the infused weapon's type and
  // its 1d6 (Elemental Cleaver), Radiant Strikes' 1d8. The row said
  // "1d12+5 slashing" with the cleaver on fire.
  _dmgShown(c, a){
    const t = String(a.dmgText || ''), p = c && c.isPC ? this._partyOf(c) : null;
    if (!p || a.spell || !t) return t;
    const fl = ((p.sheet || {}).featureList) || [], has = n => fl.some(f => f && f.name === n && !f.info);
    const clv = p.rage && !/^Unarmed Strike/i.test(a.name) && (p.active || {})['Elemental Cleaver'];
    let out = clv ? t.replace(/\s+[a-z]+$/i, ' ' + clv) + ' + 1d6 ' + clv : t;
    if (!a.ranged && (has('Radiant Strikes') || (has('Improved Divine Smite') && !/^Unarmed Strike/i.test(a.name)))) out += ' + 1d8 radiant';
    return out;
  },
  // Elemental Cleaver (Path of the Giant): "When you enter your rage, you can
  // choose one weapon… and infuse it with one of the following damage types"
  // — the type, picked here while raging; its weapons then deal that type and
  // 1d6 more of it (_rollAttack). A new rage starts with none (party.js).
  _cleaverPick(c, p){
    if (!p.rage || this._wsOf(c) || !(((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Elemental Cleaver' && !f.info)) return '';
    const v = (p.active || {})['Elemental Cleaver'] || '';
    return `<select class="tv-in tv-cleaver" data-tvcleaver="${esc(c.id)}" aria-label="Elemental Cleaver: the infused weapon's damage type"
        title="Elemental Cleaver — the weapon's damage type while raging, and 1d6 more of it on each hit">
      <option value="">Cleaver: none</option>${['acid', 'cold', 'fire', 'lightning', 'thunder'].map(t => `<option value="${t}"${v === t ? ' selected' : ''}>Cleaver: ${t}</option>`).join('')}</select>`;
  },
  _setCleaver(id, v){
    const who = this._order().find(c => c.id === id), p = who && this._partyOf(who); if (!p) return;
    const a = Object.assign({}, p.active); if (v) a['Elemental Cleaver'] = v; else delete a['Elemental Cleaver'];
    p.active = Object.keys(a).length ? a : null;
    if (v) this._log.unshift(`<strong>${esc(who.name)}</strong> — Elemental Cleaver: ${esc(v)}`);
    save(); this._render();
  },
  // A feature's switch, from the turn: on through its activation when it has
  // one (that spends its use and its action, as using it does), otherwise
  // as the sheet's button does it — its use, if it has one, and nothing else
  // (Reckless Attack is decided with the first attack, at no cost).
  _toggleState(id, key){
    const who = this._order().find(c => c.id === id); const p = who && this._partyOf(who); if (!p) return;
    const s = this._featureStates(p).find(x => x.key === key); if (!s) return;
    const on = !!(p.active || {})[key];
    if (!on){
      const a = this._activationsFor(who).find(x => x.name === key);
      if (a) return this._useActivation(id, a.i);
      const r = s.resource ? (p.resources || []).find(x => x.name === s.resource) : null;
      if (r && (+r.current || 0) <= 0){ this._setResult(`<span class="dim">${esc(who.name)} can't — no ${esc(s.resource)} left.</span>`, true); this._render(); return; }
      this._snapshot(`${who.name} · ${s.label}`);
      if (r) r.current = Math.max(0, (+r.current || 0) - 1);
      p.active = Object.assign({}, p.active, { [key]: true });
      this._log.unshift(`<strong>${esc(who.name)}</strong> — ${esc(s.label)}${r ? ' · ' + esc(r.name) + ' ' + r.current + '/' + r.max : ''}`);
      this._setResult(`<strong>${esc(who.name)}</strong> — <strong>${esc(s.label)}</strong>${s.desc ? ': ' + esc(s.desc) : ''}`, true);
    } else {
      this._snapshot(`${who.name} · ${s.label} ends`);
      const a2 = Object.assign({}, p.active); delete a2[key];
      p.active = Object.keys(a2).length ? a2 : null;
      this._log.unshift(`<strong>${esc(who.name)}</strong> — ${esc(s.label)} ends`);
      this._setResult(`<span class="dim">${esc(who.name)}'s ${esc(s.label)} ends.</span>`, true);
    }
    save(); panelDefs.party?._render?.(); panelDefs.combat?._render?.(); this._render();
  },

  // The Party panel binds its own click handler to its own body, so nothing
  // it renders is live inside this panel. Route the two actions to the same
  // methods rather than duplicating what they do.
  _classAction(act, i){
    const P = panelDefs.party; if (!P) return false;
    // Starting a Rage or a Wild Shape from the pill is the feature used: its
    // Bonus Action as well as its use, through the activation when the
    // character has one. The pill alone spent the use and left the Bonus
    // Action free for something else.
    const own = act === 'rage-on' || act === 'ws-start' ? this._order().find(x => this._partyOf(x) === state.party[i]) : null;
    const viaAct = own && this._activationsFor(own).find(x => x.name === (act === 'rage-on' ? 'Rage' : 'Wild Shape'));
    if (viaAct){ this._useActivation(own.id, viaAct.i); return true; }
    if (act === 'rage-on')  { P._setRage(i, true);  this._render(); return true; }
    if (act === 'rage-off') { P._setRage(i, false); this._render(); return true; }
    if (act === 'ws-start' || act === 'ws-edit'){ P._editWildShape(i); return true; }
    if (act === 'ws-end')   { P._endWildShape(i); this._render(); return true; }
    return false;
  },

  _renderActions(c){
    // Exactly one legal action when a PC is dying, so offer exactly that.
    if (this._isDowned(c)) return this._renderDeathSaves(c);
    const list = this._attacksFor(c);
    const manual = `<div class="tv-manual ${list.length ? '' : 'lead'}">
      <span class="tv-manual-l">${list.length ? 'Rolled it yourself?' : esc(c.name) + ' rolls — enter the result:'}</span>
      <input class="tv-in" data-tvman="tohit" type="number" placeholder="hit?"
             title="Optional — leave it blank and the damage just lands. Fill it in to have the panel check it against the target's AC."
             aria-label="Attack roll total (optional)">
      <input class="tv-in" data-tvman="dmg" type="number" placeholder="dmg" aria-label="Damage">
      ${this._dmgTypeSelect(c)}
      <label class="tv-manual-mag" title="Magical, silvered or adamantine — ticks past &quot;resistance to nonmagical attacks&quot;. A rolled attack reads this off the stat block; a number you typed carries no such clue, so without it a magic longsword does nothing to a werewolf.">
        <input type="checkbox" data-tvman="magical"><span>✦ magic</span>
      </label>
      <button class="btn ${list.length ? '' : 'primary'}" data-tv="manual"
        title="For damage or healing that isn't an attack, use − / + under the target list">Apply</button>
      ${list.length ? '<button class="tv-manual-x" data-tv="manualopen" title="Hide this row" aria-label="Hide">✕</button>' : ''}
    </div>`;
    // A character's turn has an action, a bonus action and a reaction too —
    // the pips were only drawn for a creature with attacks to roll.
    // (Unless a legendary action off this turn is waiting for its targets.)
    if (!list.length && !this._queue){
      return `<div class="tv-actions-wrap"><div class="tv-actions">${this._renderDmgRolls()}${this._renderCastReqs()}${this._renderReadied(c)}${this._incapNote(c)}${this._renderEconomy(c)}${this._renderCompanions(c)}${this._renderClassRow(c)}${manual}</div></div>`;
    }
    const manualSlot = this._manualOpen ? manual
      : `<button class="tv-manual-open" data-tv="manualopen">✎ Rolled it yourself?</button>`;
    // Who the next roll is at: how far, for each attack's reach or range.
    const tgtA = this._armed && this._armed !== c.id ? this._order().find(o => o.id === this._armed) : null;
    const rows = list.map((a, i) => {
      // A legendary action is spent from the Legendary bar, at the end of
      // someone else's turn — never one of the creature's own actions.
      if (a.group === 'legendary' || a.group === 'lair') return '';
      const line = a.pc
        ? (a.save ? esc(a.dmgText || '—') : `${a.bonus >= 0 ? '+' : ''}${a.bonus} to hit · ${esc(this._dmgShown(c, a) || '—')}${a.beams > 1 ? ' · ' + a.beams + ' beams' : ''}`)
        : `${a.toHit === 'auto' ? 'automatic hit · ' : a.toHit ? esc(a.toHit) + ' to hit · ' : ''}${this._partsNow(c, tgtA, a).map(pt => `${pt.avg ? pt.avg + ' (' + esc(pt.dice) + ')' : esc(pt.dice)} ${esc(pt.type)}${pt.ifAdv ? ' with advantage' : ''}`).join(' + ') || esc(a.effect || '')}`;
      const rayLine = a.rays && a.rays.length ? a.rays.length + ' rays, ' + (a.shots > 1 ? a.shots + ' at random' : 'one at random') : '';
      const spent = (c.rechargeSpent || []).includes(a.rechargeAs || a.name);
      const left = a.pc ? null : this._usesLeft(c, a);
      const usedNow = left === 0 && (c.usesRound || {})[a.name] === (state.combatRound || 0) + ':' + (state.activeCombatantId || '');
      const rc0 = tgtA ? this._rangeCheck(c, tgtA, a) : null;
      const rech = (rc0 ? `<span class="tv-save tv-range ${rc0.out ? 'out' : ''}" title="${esc(rc0.out || rc0.dis)}">${rc0.out ? (/reach/.test(rc0.out) ? 'out of reach' : 'out of range') : 'long range'} · ${rc0.ft} ft</span>` : '') + (a.recharge
        ? `<span class="tv-save rech" title="Recharges on a d6 roll of ${esc(String(a.recharge))} at the start of its turn">↺ ${esc(String(a.recharge))}</span>`
        : '') + (a.againNow ? `<span class="tv-save rech" title="Concentrating on it: its effect again${a.bonusAction ? ' for a Bonus Action' : ''}, no use spent">again</span>` : '')
        + (left != null ? `<span class="tv-save rech" title="Uses that don't come back in this fight">${left}/${this._usesMax(a)} ${a.slotLevel ? this._ordLevel(a.slotLevel) + ' slots' : 'left'}</span>` : '');
      let ctl;
      if (left === 0 && !usedNow){
        ctl = `${rech}<span class="tv-act-note">used up</span>`;
      } else if (spent){
        // The app rolls the d6 at the start of its turn; a DM rolling at the
        // table had no way to say it came back.
        ctl = `${rech}<span class="tv-act-note">spent — recharges on its turn</span>
          <button class="btn" data-tv="rech" data-name="${esc(a.rechargeAs || a.name)}" title="You rolled the recharge at the table and it came back">↺ Recharged</button>`;
      } else if (a.heal){
        ctl = `${rech}<button class="btn" data-tv="mheal" data-ai="${i}" title="${esc(a.heal.reel ? 'Pulls them in, on the map' : a.heal.temp ? (a.heal.self ? 'Temporary hit points for itself' : 'Temporary hit points for the creature picked on the right (itself if none)') : a.heal.self ? 'It heals itself' : 'Heals the creature picked on the right (itself if none)')}">${a.heal.reel ? '⇤ Pull' : ICO('i-heart') + (a.heal.temp ? 'Temp HP' : 'Heal')}</button>`;
      } else if (a.rays && a.rays.length){
        // Random rays, one at a time, each at whoever is picked for it.
        ctl = `${rech}<button class="btn" data-tv="rays" data-ai="${i}" title="Random rays, one at a time: pick a target for each. Each target’s save is rolled here">${a.shots > 1 ? 'Shoot ' + a.shots + ' rays' : 'Shoot a ray'}</button>`;
      } else if (a.save){
        // A breath weapon has no attack roll, so there is nothing to roll to
        // hit — the decision is whether the target made its save. Two buttons
        // instead of one, and no d20.
        ctl = `${rech}<span class="tv-save">DC ${a.save.dc} ${esc(String(a.save.ability).slice(0,3).toUpperCase())}</span>
          <button class="btn" data-tv="save" data-ai="${i}" data-half="0" title="${a.save.drop0 ? 'Target failed the save — it drops to 0 hit points' : 'Target failed the save — full damage'}">${a.save.drop0 ? 'Failed — 0 HP' : 'Failed'}</button>
          ${a.save.half ? `<button class="btn" data-tv="save" data-ai="${i}" data-half="1" title="Target saved — half damage">Saved ½</button>`
            : a.save.onSuccess ? `<button class="btn" data-tv="save" data-ai="${i}" data-half="1" title="Target saved — the damage a success takes">Saved</button>`
            // (no damage — a charm, a curse, a Slow: the save made, logged and its use spent)
            : !(a.parts || []).length ? `<button class="btn" data-tv="save" data-ai="${i}" data-half="1" title="Target saved — nothing happens">Saved</button>` : ''}
          <button class="btn" data-tv="area" data-ai="${i}" title="Several targets: each rolls its own save, the damage is rolled once">Area…</button>`;
      } else if (a.pc ? !!a.dmgText : ((a.parts || []).length || (a.effect && a.toHit))){
        ctl = `${rech}<button class="btn" data-tv="roll" data-ai="${i}" aria-label="Roll ${esc(a.name)}">${ICO('i-dice')}Roll</button>`
          // A hit that then calls for a save (an assassin's poison): its damage, once the hit lands.
          + (a.rider ? `<span class="tv-save" title="On a hit: ${esc((a.rider.parts || []).map(pt => pt.dice + ' ' + pt.type).join(' + '))}">then DC ${a.rider.dc} ${esc(String(a.rider.ability).slice(0,3).toUpperCase())}</span>
          <button class="btn" data-tv="rider" data-ai="${i}" data-half="0" title="On a hit, the target failed the save: ${esc((a.rider.parts || []).map(pt => pt.dice + ' ' + pt.type).join(' + '))}">Failed</button>
          ${a.rider.half ? `<button class="btn" data-tv="rider" data-ai="${i}" data-half="1" title="On a hit, the target made the save: half">Saved ½</button>` : ''}` : '')
          + (!a.pc && a.onHit ? `<span class="tv-save" title="On a hit: ${esc(this._onHitText(a.onHit))}">then ${esc(a.onHit.dc ? 'DC ' + a.onHit.dc + ' ' + a.onHit.ability + ' or ' : '')}${esc(this._ohWhat(a.onHit))}</span>` : '');
      } else {
        ctl = `<span class="tv-act-note">no damage parsed</span>`;
      }
      return `<div class="tv-act">
        <div class="tv-act-body">
          <div class="tv-act-name">${esc(a.name)}${a.mastery ? ` <span class="tv-mastery" title="${esc(a.masteryText || SKT_MASTERY_TEXT[a.mastery] || '')}">${esc(a.mastery)}</span>` : ''}</div>
          <div class="tv-act-line">${rayLine || line}${this._altChip(c, tgtA, a, i)}${this._plusChips(c, tgtA, a, i)}</div>
        </div>
        <div class="tv-act-ctl">${ctl}</div>
      </div>`;
    }).join('');

    // Multiattack is the instruction for the whole turn, so it sits above the
    // individual attacks. Shown VERBATIM: "Run 3" only appears when the
    // wording resolved to real attacks, because a button that silently did
    // less than the sentence says is worse than no button.
    const m = this._multiOf(c);
    const q = this._queue;
    let head = '';
    if (q){
      const it = q.items[q.i];
      // (a legendary action's steps are the legendary creature's, not this one's)
      const qsrc = this._order().find(x => x.id === q.srcId) || c;
      head = `<div class="tv-multi run${q.legendary ? ' legend' : ''}">
        <span class="tv-multi-tag">${q.lair ? 'Lair' : q.legendary ? 'Legendary' : q.label ? esc(q.label) : q.pc ? 'Attack' : 'Multiattack'} ${q.i + 1}/${q.items.length}</span>
        <span class="tv-multi-text">${q.lair ? esc(q.name) + '’s lair: ' : q.legendary ? esc(q.name) + ' · ' + esc(q.legendary) + ': ' : ''}<b>${esc(it ? it.name : '')}</b> — pick a target on the right</span>
        ${it && it.save && !((this._attacksFor(qsrc) || [])[it.ai] || {}).rays ? `<button class="btn" data-tv="qarea" title="Several targets: each rolls its own save, the damage is rolled once">Area…</button>` : ''}
        ${it && (it.choice || []).length > 1 ? `<span class="tv-multi-pick" title="${q.pc ? 'Any of their weapons' : 'The stat block lets this swing be any of these'}">${it.choice.map(ai => {
          const nm = ((this._attacksFor(qsrc) || [])[ai] || {}).name || '';
          return `<button class="btn small${ai === it.ai ? ' primary' : ''}" data-tv="qpick" data-ai="${ai}">${esc(nm)}</button>`;
        }).join('')}</span>` : ''}
        <span class="tv-multi-pips">${q.items.map((x, k) =>
          `<span class="tv-multi-pip${k < q.i ? ' done' : k === q.i ? ' now' : ''}">${esc(x.name)}</span>`).join('')}</span>
        <button class="btn" data-tv="qmiss" title="This one missed — skip to the next">Miss</button>
        <button class="btn" data-tv="qstop">Stop</button>
      </div>`;
    } else if (m){
      head = `<div class="tv-multi">
        <span class="tv-multi-tag">${m.pc ? 'Attack ×' + m.n : 'Multiattack'}</span>
        <span class="tv-multi-text">${esc(m.text)}</span>
        ${m.plan.length || m.ask ? `<button class="btn" data-tv="multi"
            title="${esc(m.plan.length ? m.plan.map(p => p.name).join(' → ') : 'One for each of its ' + m.ask.what)} — roll each in turn, choosing a target for every one"
            >${ICO('i-dice')}Run${m.plan.length ? ' ' + m.plan.length + (m.plan.every(p => !p.save) ? ' attack' + (m.plan.length === 1 ? '' : 's') : '') : '…'}</button>` : ''}
      </div>`;
    }
    // Reckless (a monster's trait: a 2014 berserker, a minotaur): "At the
    // start of its turn, the berserker can gain advantage on all melee weapon
    // attack rolls during that turn, but attack rolls against it have
    // advantage until the start of its next turn." Taken here; only the
    // sticky Adv could give the first half, and nothing the second.
    const reckOk = c && !c.isPC && this._recklessTrait(c);
    const reckBtn = reckOk ? `<button class="btn ${c.reckless ? 'primary' : ''}" data-tv="reckless" aria-pressed="${!!c.reckless}" ${c.reckless ? 'disabled' : ''}
        title="${esc(c.reckless ? 'Reckless this turn: advantage on its melee weapon attacks; attacks against it have advantage until the start of its next turn' : 'Reckless: advantage on its melee weapon attacks this turn — attacks against it have advantage until the start of its next turn')}">Reckless</button>` : '';
    // Charge (a boar's, a lion's Pounce, a 2024 ox's Gore): pressed when it
    // moved far enough straight at its target — the next hit with that
    // attack adds the extra dice and the knock-down.
    const chg = c && !c.isPC ? this._chargeAttacks(c) : [];
    const chOn = !!(chg.length && c.charged && c.charged.turn === this._turnKey());
    const ch0 = chg[0] && chg[0].charge;
    const chBtn = ch0 ? `<button class="btn ${chOn ? 'primary' : ''}" data-tv="charge" aria-pressed="${chOn}"
        title="${esc((ch0.trait || 'Charge') + (ch0.dive ? ': it dived at least ' : ': it moved at least ') + ch0.ft + ' ft straight toward its target — its next hit with ' + chg.map(a => a.name).join(' or ') + (ch0.dice ? ' adds ' + ch0.dice : '') + (ch0.dc ? (ch0.dice ? ' and' : '') + ' asks a DC ' + ch0.dc + ' ' + ch0.ability + ' save or prone' : '') + (chOn ? ' (on — click to take it back)' : ''))}">${esc(ch0.trait || 'Charge')}</button>` : '';
    const advBtn = (v, label, title) =>
      `<button class="btn ${this._adv === v ? 'primary' : ''}" data-tv="adv" data-v="${v}" title="${title}">${label}</button>`;
    const advBar = `<div class="tv-advbar" title="Sticky for the turn — Reckless Attack lasts all of it. Shift-click a Roll for advantage, Alt-click for disadvantage.">
      ${advBtn(-1, 'Disadv', 'Roll two d20 and keep the lower')}
      ${advBtn(0, 'Straight', 'One d20')}
      ${advBtn(1, 'Adv', 'Roll two d20 and keep the higher')}
      ${reckBtn}${chBtn}
      ${this._brutalOk(c) ? `<button class="btn ${this._brutal === this._turnKey() + '|' + c.id ? 'primary' : ''}" data-tv="brutal" aria-pressed="${this._brutal === this._turnKey() + '|' + c.id}"
          title="Brutal Strike: the next Strength attack gives up Reckless Attack's advantage; if it hits, ${esc(this._brutalOk(c).dice)} more and a blow (${esc(this._brutalOk(c).note.replace(/^.*?Hamstring Blow/, 'Forceful or Hamstring Blow'))})">Brutal Strike</button>` : ''}
      ${this._sunSensitive(c) || this._lightSensitive(c) ? `<button class="btn tv-sun ${state.combatSunlight ? 'primary' : ''}" data-tv="sun" aria-pressed="${!!state.combatSunlight}"
          title="${this._sunSensitive(c) ? 'Sunlight Sensitivity: in sunlight' : 'Light Sensitivity: in bright light'}, its attack rolls (and sight-based Perception) have disadvantage. For the whole scene, until switched off.${this._sunSensitive(c) ? '' : ' Without it, the map’s light where it stands, once the map’s light is set.'}">In sunlight</button>` : ''}
    </div>`;
    // The manual row sits OUTSIDE the scroller. .tv-actions gives way so the
    // result line stays on screen, which meant that on a creature with three
    // or more attacks the "rolled it yourself" row scrolled out of reach —
    // and that row is the fallback for every attack the parser didn't get,
    // so it is the last thing that should disappear when the list gets long.
    // Stunned or paralyzed on its own turn: it can't act — said, not enforced
    // (the DM may have left a condition on by mistake).
    const incapNote = this._incapNote(c);
    return `<div class="tv-actions-wrap">
      <div class="tv-actions">${this._renderDmgRolls()}${this._renderCastReqs()}${this._renderReadied(c)}${incapNote}${this._renderEconomy(c)}${this._renderCompanions(c)}${this._renderClassRow(c)}${head}${this._renderBonusActions(c)}${advBar}${rows}</div>
      ${manualSlot}
    </div>`;
  },

  // ─── Painting only what changed ───────────────────────────────────────────
  // _render used to rewrite the panel's entire innerHTML, and it runs on every
  // combat change — so one point of damage to anyone destroyed and rebuilt
  // every node in the panel. Measured: a DM part-way through typing 27 into
  // the manual damage box, with a damage type picked and the cursor in the
  // field, lost all three the moment a player took a point of damage
  // elsewhere. Scroll position and focus went with them.
  //
  // The fix is not a diffing library. Each region already has a builder that
  // returns a string; keep the last string written and only touch the DOM
  // when the new one differs. A region whose markup is static — the manual
  // row, whose VALUES live in the DOM and not the template — is then never
  // rewritten at all, so what you typed stays typed.
  _regions(c){
    const list = this._isDowned(c) ? [] : this._attacksFor(c);
    return [
      ['.tv-init',       () => this._renderInit()],
      ['.tv-init-tools', () => this._renderInitTools()],
      ['.tv-headwrap',   () => this._renderActorHead(c)],
      ['.tv-actbody',    () => this._renderActions(c)],
      ['.tv-legendary',  () => this._renderLegendary() + this._renderLair() + this._renderOnHits() + this._renderSplits() + this._renderCorrodes() + this._renderAuras(c) + this._renderPcExtras() + this._renderPcMiss() + this._renderSentinel()],
      // Beside a result, the way to take it back: the app's one history, so
      // it is the same step Ctrl+Z would undo.
      ['.tv-result',     () => !this._result ? '' : this._result
          + (typeof sktUndoLabel === 'function' && sktUndoLabel() ? `<button class="btn tv-undo" data-tv="undo"
              title="Undo ${esc(sktUndoLabel())} (Ctrl+Z)">${ICO('i-undo')}Undo</button>` : '')],
      ['.tv-traits',     () => this._renderTraits(c)],
      ['.tv-log',        () => this._renderLog()],
      ['.tv-targets',    () => this._renderTargets(c)],
      ['.tv-adjust',     () => this._renderAdjust()],
      // (and the end-of-turn saves waiting — Hold Person, a rogue's poison)
      ['.tv-pendingwrap',() => this._renderPending() + this._renderCondSaves()],
      ['.tv-turnline',   () => this._renderTurnline(c)],
      ['.tv-addrow',     () => this._editInit ? this._renderAddRow() : ''],
    ];
  },

  _paint(c){
    const b = this._body; if (!b) return;
    this._painted = this._painted || {};
    let wrote = 0;
    this._regions(c).forEach(([sel, fn]) => {
      const el = b.querySelector(sel); if (!el) return;
      let html; try { html = fn(); } catch(e){ return; }
      if (this._painted[sel] === html) return;      // byte-identical: leave it
      this._painted[sel] = html;
      el.innerHTML = html;
      wrote++;
    });
    // Classes that live on containers rather than in their content.
    const res = b.querySelector('.tv-result');
    if (res) res.classList.toggle('on', !!this._resultLive);
    const add = b.querySelector('.tv-addrow');
    if (add) add.hidden = !this._editInit;
    // Before the fight starts the button starts it. The panel showed the first
    // in the list (on their bonus) as if it were their turn, End turn under
    // them — and that press is what started the fight. (The first ▶ rolls the
    // monsters still on their bonus: the tracker's _nextTurn.)
    const end = b.querySelector('.tv-end');
    if (end){ const want = this._preFight() ? 'Start the fight' : 'End turn'; if (end.textContent !== want) end.textContent = want; }
    return wrote;
  },

  // ─── Legendary actions ────────────────────────────────────────────────────
  // These fire at the END of somebody else's turn, which is exactly the moment
  // this panel is showing and exactly why they had no home in it. So they are
  // offered for every legendary creature that ISN'T the one acting — on the
  // dragon's own turn there is nothing to spend.
  //
  // The pool is the tracker's own legendaryUsed/legendaryMax, so spending here
  // empties the same pips the Combat Tracker draws.
  // "The dragon can't take this action again until the start of its next
  // turn" — 95 legendary actions say so (most of the 2024 Monster Manual's):
  // once between its turns, however many actions are left. It could take
  // Sonic Boom three times running.
  _legendaryOnce(a){ return /can.t take this action again until the start of (?:its|his|her|their) next turn/i.test(String((a && a.text) || '')); },
  _legendaryOnceUsed(c, a){ return !!(a && (c.legOnce || []).includes(a.name)); },
  _legendaryRows(){
    const cur = this._turnOf();
    return this._order()
      // (an incapacitated creature can't take legendary actions)
      .filter(c => c.legendaryMax && (c.hp || 0) > 0 && c.id !== (cur && cur.id) && !this._incap(c))
      .map(c => ({
        c,
        left: (c.legendaryMax || 0) - (c.legendaryUsed || 0),
        acts: this._rawList((this._entryOf(c) || {})._raw, ['legendary_actions', 'legendary']),
      }));
  },
  // "Wing Attack (Costs 2 Actions)" — the price is written into the name, also
  // as "(2 Actions)" and, for a spell by its level, "(Costs 1–3 Actions)": the
  // least it can cost.
  _legendaryCost(name){
    const m = /\((?:costs?\s+)?(\d+)(?:\s*[–-]\s*\d+)?\s+actions?\)/i.exec(String(name));
    return m ? parseInt(m[1], 10) : 1;
  },
  _legendaryBare(name){
    return String(name).replace(/\s*\((?:costs?\s+)?\d+(?:\s*[–-]\s*\d+)?\s+actions?\)/i, '').trim();
  },
  // What a legendary action does, as steps the Multiattack queue runs: its own
  // row (a Wing Attack's save, an "Infernal Majesty"), an attack its name
  // names ("Tail Attack"), what its text says to make ("makes one Rend
  // attack", "two Morningstar attacks or one Double-Barreled Musket attack",
  // "uses Poison Breath"), or a damaging spell it casts ("Bel casts Fireball").
  // Nothing rollable — a move, a Perception check — and there are no steps.
  _legendarySteps(c, act){
    const entry = this._entryOf(c), raw = entry && entry._raw;
    const list = this._attacksFor(c) || [];
    const bare = this._legendaryBare(act.name).toLowerCase();
    const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const step = ai => [Object.assign({ ai, name: list[ai].name }, list[ai].save && !list[ai].toHit ? { save: true } : {})];
    const usable = x => (x.parts || []).length || x.save || x.effect || x.rays;
    const own = x => x.group !== 'legendary' && x.group !== 'reaction' && x.group !== 'lair' && !x.monsterSpell;
    const base = s => String(s).replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    let ai = list.findIndex(x => x.group === 'legendary' && this._legendaryBare(x.name).toLowerCase() === bare && usable(x));
    // A heal on itself that comes with an action it names — an aboleth's
    // Psychic Drain ("it uses Consume Memories and regains 5 (1d10) Hit
    // Points"): that action first, at a target, then the heal.
    if (ai >= 0 && list[ai].heal){
      const used = list.map((x, i) => i).filter(i => i !== ai && own(list[i]) && usable(list[i]) && !list[i].heal
        && new RegExp('\\buses\\s+(?:its\\s+)?' + reEsc(base(list[i].name)).replace(/\s+/g, '\\s+') + '\\b', 'i').test(act.text));
      if (used.length) return [Object.assign({ ai: used[0], name: list[used[0]].name }, used.length > 1 ? { choice: used } : {},
        list[used[0]].save && !list[used[0]].toHit ? { save: true } : {})].concat(step(ai));
    }
    if (ai >= 0) return step(ai);
    // "Tail Attack", "Bite": the attack by that name, and only that ("Sever
    // Psychic Link" is not the Psychic Link).
    ai = list.findIndex(x => own(x) && x.name && (base(x.name) === bare || base(x.name) + ' attack' === bare));
    if (ai >= 0) return step(ai);
    const choose = ais => ais.length ? [Object.assign({ ai: ais[0], name: list[ais[0]].name }, ais.length > 1 ? { choice: ais } : {},
      list[ais[0]].save && !list[ais[0]].toHit ? { save: true } : {})] : [];
    const txt = act.text;
    // "one claw attack, tail attack, wing attack, or flipper attack", "makes
    // one bite attack or uses its Swallow", "uses one random eye ray": the
    // ones it names, one of them.
    const namedIn = list.map((x, i) => i).filter(i => {
      if (!own(list[i]) || !usable(list[i])) return false;
      const nm = reEsc(base(list[i].name).replace(/s$/, '')).replace(/\s+/g, '\\s+');
      return nm && new RegExp('\\b' + nm + 's?\\s+attacks?\\b|\\buses\\s+(?:\\w+\\s+){0,2}' + nm + 's?\\b|\\brecharges\\s+(?:its|his|her|their)\\s+' + nm + 's?\\b', 'i').test(txt);
    });
    // The sentence read as a Multiattack's would be, against the creature's
    // other actions (its legendary rows can't be one of the swings).
    const parsed = raw && panelDefs.attacks ? panelDefs.attacks._parsed(raw) : null;
    const multi = parsed && typeof sktParseMultiattack === 'function'
      ? sktParseMultiattack({ actions: [{ name: 'Multiattack', desc: act.text }] }) : null;
    if (multi){
      const attacks = parsed.attacks.map(x => x.group === 'legendary' || x.group === 'reaction' ? { name: '\u0000', save: true, group: x.group } : x);
      const plan = panelDefs.attacks._plan({ attacks, multi, magical: parsed.magical }, { count: c.multiCount, named: true });
      // "one Claw or Tail attack" read as the Claw: either.
      if (plan.length === 1 && !plan[0].choice && namedIn.length > 1 && namedIn.includes(plan[0].ai))
        return choose([plan[0].ai].concat(namedIn.filter(i => i !== plan[0].ai)));
      if (plan.length) return plan;
    }
    if (namedIn.length) return choose(namedIn);
    // "makes one attack", "makes a weapon attack", "makes one melee attack":
    // any of its own — a melee one when it says so.
    const anyM = /\bmakes?\s+(?:one|an?)\s+(melee\s+|ranged\s+)?(?:weapon\s+)?attack\b/i.exec(txt);
    if (anyM){
      let ais = list.map((x, i) => i).filter(i => own(list[i]) && usable(list[i]) && !(list[i].save && !list[i].toHit));
      if (anyM[1]) ais = ais.filter(i => /melee/i.test(anyM[1]) ? !list[i].ranged : list[i].ranged);
      if (/weapon/i.test(anyM[0])) ais = ais.filter(i => !list[i].spell && !/spell|cantrip/i.test(list[i].name));
      if (ais.length) return choose(ais);
    }
    // A damaging spell it casts: "Bel casts Fireball", "casts Blight or Dispel
    // Magic"; "casts a cantrip", "one of its cantrips" — any of them.
    const spells = list.map((x, i) => i).filter(i => list[i].monsterSpell && new RegExp('\\bcasts?\\s+(?:the\\s+)?(?:[\\w\'’-]+\\s+(?:or|and)\\s+)?' + reEsc(list[i].spellName) + '\\b', 'i').test(txt));
    if (spells.length) return choose(spells);
    if (/\bcasts?\s+(?:a|one|one of (?:its|his|her|their))\s+cantrips?\b/i.test(txt)) return choose(list.map((x, i) => i).filter(i => list[i].monsterSpell && list[i].spellLevel === 0));
    return [];
  },
  // ─── Lair actions ─────────────────────────────────────────────────────────
  // On initiative 20 a creature fighting in its lair (the tracker's "In its
  // lair" switch) takes one of its lair's effects: once a round, and usually
  // not the same one two rounds running. Each effect that rolls — a magma
  // geyser's Dexterity save, a tremor's — is a row of its own, run through the
  // queue like a legendary action; the rest are spent, logged and read out.
  _lairRowCache: new WeakMap(),
  _lairRowsFor(raw){
    if (!raw || !Array.isArray(raw.lair_options) || !raw.lair_options.length) return [];
    let rows = this._lairRowCache.get(raw);
    if (!rows){
      rows = [];
      raw.lair_options.forEach((o, i) => {
        const p = typeof sktParseMonsterAttack === 'function' ? sktParseMonsterAttack({ name: this._lairLabel(o), desc: o.desc }) : null;
        if (p && ((p.parts || []).length || p.save || p.effect)) rows.push(Object.assign(p, { group: 'lair', lairIndex: i }));
      });
      this._lairRowCache.set(raw, rows);
    }
    return rows;
  },
  // A named effect by its name; an unnamed one by its first few words.
  _lairLabel(o){
    if (o && o.name) return sktPlainEntries(o.name);
    const w = sktPlainEntries(String((o && o.desc) || '')).replace(/[\x01-\x07]/g, '').trim().split(/\s+/);
    return w.slice(0, 4).join(' ').replace(/[,.;:]$/, '') + (w.length > 4 ? '…' : '');
  },
  _lairOpen(c, i){
    const raw = (this._entryOf(c) || {})._raw || {};
    const round = state.combatRound || 1, u = c.lairUsed;
    if (u && u.round === round) return false;
    if (raw.lair_norepeat && u && u.round === round - 1 && u.i === i) return false;
    return true;
  },
  _renderLair(){
    return this._order().filter(c => c.lair && (c.hp || 0) > 0 && !c.dead).map(c => {
      const raw = (this._entryOf(c) || {})._raw || {};
      const opts = raw.lair_options || [];
      if (!opts.length) return '';
      const round = state.combatRound || 1, used = c.lairUsed && c.lairUsed.round === round;
      const btns = opts.map((o, i) => {
        const open = this._lairOpen(c, i);
        const why = used ? 'Its lair has acted this round' : !open ? 'Not the same effect two rounds in a row' : '';
        return `<button class="btn ${open ? '' : 'tv-cant'}" data-tv="lair" data-id="${esc(c.id)}" data-i="${i}" ${open ? '' : 'disabled'}
                        title="${esc((why ? why + ' — ' : '') + sktPlainEntries(String(o.desc || '')).replace(/[\x01-\x07]/g, ''))}">${esc(this._lairLabel(o))}</button>`;
      }).join('');
      return `<div class="tv-multi legend lair">
        <span class="tv-multi-tag">Lair · init 20</span>
        <span class="tv-multi-text"><b>${esc(c.name)}</b>${used ? ' <span class="dim">· done this round</span>' : ''}</span>
        ${btns}
      </div>`;
    }).join('');
  },
  _useLair(id, i){
    const c = this._order().find(x => x.id === id); if (!c || !this._lairOpen(c, i)) return;
    const raw = (this._entryOf(c) || {})._raw || {};
    const o = (raw.lair_options || [])[i]; if (!o) return;
    c.lairUsed = { round: state.combatRound || 1, i };
    const label = this._lairLabel(o), text = sktPlainEntries(String(o.desc || '')).replace(/[\x01-\x07]/g, '');
    this._log.unshift(`<strong>${esc(c.name)}</strong> lair action — ${esc(label)}`);
    const list = this._attacksFor(c) || [];
    const ai = list.findIndex(x => x.group === 'lair' && x.lairIndex === i);
    if (this._queue) this._finishMulti(true);
    save(); panelDefs.combat?._render?.();
    this._setResult(`<strong>${esc(c.name)}</strong>'s lair — ${esc(label)}. <span class="dim">${esc(text)}</span>`, true);
    if (ai >= 0){
      const a = list[ai];
      this._queue = { srcId: c.id, name: c.name, items: [Object.assign({ ai, name: a.name }, a.save && !a.toHit ? { save: true } : {})], i: 0, hits: 0, misses: 0, legendary: label, lair: true };
    }
    this._render();
  },
  _renderLegendary(){
    const rows = this._legendaryRows().filter(r => r.acts.length);
    if (!rows.length) return '';
    return rows.map(r => {
      const pips = Array.from({ length: r.c.legendaryMax }, (_, i) =>
        `<span class="tv-pip-o ${i < r.left ? '' : 'off'}"></span>`).join('');
      const btns = r.acts.map((a, ai) => {
        const cost = this._legendaryCost(a.name);
        const once = this._legendaryOnceUsed(r.c, a), over = cost > r.left || once;
        return `<button class="btn ${over ? 'tv-cant' : ''}" data-tv="legend" data-id="${esc(r.c.id)}"
                        data-ai="${ai}" ${over ? 'disabled' : ''} title="${esc((once ? 'Taken — not again until the start of its next turn. ' : '') + a.text)}">
          ${esc(this._legendaryBare(a.name))}${cost > 1 ? ` <span class="tv-react-cost">· ${cost}</span>` : ''}
        </button>`;
      }).join('');
      return `<div class="tv-multi legend">
        <span class="tv-multi-tag">Legendary</span>
        <span class="tv-multi-text"><b>${esc(r.c.name)}</b><span class="tv-pips">${pips}</span></span>
        ${btns}
      </div>`;
    }).join('');
  },
  _useLegendary(id, ai){
    const c = this._order().find(x => x.id === id); if (!c) return;
    const acts = this._rawList((this._entryOf(c) || {})._raw, ['legendary_actions', 'legendary']);
    const a = acts[ai]; if (!a) return;
    const cost = this._legendaryCost(a.name);
    const left = (c.legendaryMax || 0) - (c.legendaryUsed || 0);
    if (cost > left && sktRuleOn('legendary')) return;
    if (this._legendaryOnceUsed(c, a)) return;
    this._snapshot(`${c.name} · ${this._legendaryBare(a.name)}`);
    c.legendaryUsed = (c.legendaryUsed || 0) + cost;
    if (this._legendaryOnce(a)) c.legOnce = (c.legOnce || []).concat([a.name]);
    const bare = this._legendaryBare(a.name);
    this._log.unshift(`<strong>${esc(c.name)}</strong> legendary — ${esc(bare)} <span style="opacity:.7">· ${c.legendaryMax - c.legendaryUsed}/${c.legendaryMax} left</span>`);
    // What it rolls runs as a queue: a target clicked for each step (a save
    // step can go to several through Area…), and none of it is the turn's
    // action — it is the creature's, off its turn.
    const steps = this._legendarySteps(c, a);
    const fmTxt = this._grantFreeMove(c, a.text), fmNote = fmTxt ? ` <span class="dim">·${esc(fmTxt.replace(/^ — /, ' '))}</span>` : '';
    if (this._queue) this._finishMulti(true);
    save(); panelDefs.combat?._render?.();
    if (steps.length){
      this._queue = { srcId: c.id, name: c.name, items: steps, i: 0, hits: 0, misses: 0, legendary: bare };
      this._setResult(`<strong>${esc(c.name)}</strong> — ${esc(bare)}. <span class="dim">${esc(a.text)}</span>${fmNote}`, true);
      // A single attack with a target already picked: rolled now.
      if (steps.length === 1 && this._armed && !steps[0].save && this._armed !== c.id){ this._rollQueueStep(this._armed); return; }
      // …and one that heals the creature itself: no target to pick.
      const h0 = (this._attacksFor(c) || [])[steps[0].ai];
      if (steps.length === 1 && h0 && h0.heal && h0.heal.self){ this._rollQueueStep(c.id); return; }
      this._render();
      return;
    }
    this._setResult(`<strong>${esc(c.name)}</strong> — ${esc(bare)}. <span class="dim">${esc(a.text)}</span>${fmNote}`, true);
    this._render();
  },

  // The rest of the stat block — the part a two-action monster otherwise
  // leaves as a hole under its actions.
  _renderTraits(c){
    const p = this._partyOf(c);
    const bits = [], traits = [];
    const ws = this._wsOf(c);
    if (p && ws){
      // The beast's own passives — the druid's speed and senses are not the
      // ones in play, and a wolf's 40 ft matters on the very turn this shows.
      const raw = this._wsRaw(ws);
      // speed.walk is sometimes a number (30) and sometimes an already-worded
      // string ("50 ft."), so only add the unit when it isn't there — the
      // obvious concatenation produced "Speed 50 ft. ft".
      const w = raw && (typeof raw.speed === 'string' ? raw.speed : (raw.speed && raw.speed.walk));
      const sp = w == null || w === '' ? ''
               : (typeof w === 'number' ? w + ' ft' : String(w));
      if (sp) bits.push(['Speed', this._plain(sp)]);
      if (raw){ const sen = this._plain(raw.senses); if (sen) bits.push(['Senses', sen]); }
      if (ws.resistances && ws.resistances.length)  bits.push(['Resists', ws.resistances.join(', ')]);
      if (ws.immunities && ws.immunities.length)    bits.push(['Immune', ws.immunities.join(', ')]);
      bits.push([sktFormWord(ws), `${p.name} has ${p.hp} HP of their own`]);
      if (p.concentration) bits.push(['Concentrating', p.concentration]);
      if (raw) this._rawList(raw, ['special_abilities', 'trait']).forEach(t => traits.push(t));
      (p.buffs || []).forEach(b => traits.push({ name: b.label || 'Buff', text: b.note || '' }));
    } else if (p){
      if (p.spd) bits.push(['Speed', p.spd + ' ft']);
      if (p.pp) bits.push(['Passive Perception', p.pp]);
      if (p.rage) bits.push(['Rage', 'raging']);
      if (p.concentration) bits.push(['Concentrating', p.concentration]);
      (p.buffs || []).forEach(b => traits.push({ name: b.label || 'Buff', text: b.note || '' }));
    } else {
      const entry = this._entryOf(c);
      if (entry){
        const raw = entry._raw || {};
        if (entry.speed || raw.speed) bits.push(['Speed', this._plain(entry.speed || raw.speed)]);
        // senses is an OBJECT here ({darkvision:'60 ft.', passive_perception:8})
        // and the damage lists are arrays, empty far more often than not.
        // String()-ing either gave "[object Object]" and a bare "Resists".
        const sen = this._plain(raw.senses); if (sen) bits.push(['Senses', sen]);
        const lang = this._plain(raw.languages); if (lang) bits.push(['Languages', lang]);
        const res = this._plain(raw.damage_resistances); if (res) bits.push(['Resists', res]);
        const imm = this._plain(raw.damage_immunities); if (imm) bits.push(['Immune', imm]);
        const cim = this._plain(raw.condition_immunities); if (cim) bits.push(['Can’t be', cim]);
        this._rawList(raw, ['special_abilities', 'trait']).forEach(t => traits.push(t));
      }
    }
    (c.buffs || []).forEach(b => { if (!traits.some(t => t.name === (b.label || 'Buff'))) traits.push({ name: b.label || 'Buff', text: b.note || '' }); });
    // Labelled rows, then each trait as its own short paragraph. It was one
    // run-on line of passives ("Speed walk 30 ft.   Darkvision 120 ft. …") and
    // the traits as 11px grey text the full width of the window — 180
    // characters a line, with nothing to find the next trait by.
    const p1 = bits.length ? `<dl class="tv-passive">${bits.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(String(v))}</dd></div>`).join('')}</dl>` : '';
    const p2 = traits.length ? `<div class="tv-traits-l">Traits</div>` + traits.map(t =>
      `<div class="tv-trait"><b>${esc(t.name)}</b>${t.text ? `<span>${esc(t.text)}</span>` : ''}</div>`).join('') : '';
    // A PC's class features are the Party panel's Features tab, which resolves
    // them from the same class data. Pointed at rather than reimplemented —
    // two renderers for one list is two things to keep in step.
    return p1 + p2;
  },

  // Who the active creature can target, the likeliest first: its living
  // enemies, then its allies, then the fallen enemies and the dead (dimmed) — each group in
  // initiative order. With a party of seven, the enemy was below them all.
  _targetOrder(c){
    const side = c ? this._sideOf(c) : null;
    // (a downed ally stays with the allies: that is who a healer is looking for)
    const rank = t => { const foe = side && this._sideOf(t) !== side, down = (t.hp || 0) <= 0;
      return t.dead || (foe && down) ? 2 : foe ? 0 : 1; };
    return this._order().filter(t => t.id !== (c && c.id)).map((t, i) => ({ t, i, r: rank(t) }))
      .sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.t);
  },
  // ─── Cover ────────────────────────────────────────────────────────────────
  // Half cover is +2 to AC (and Dexterity saves), three-quarters +5, and
  // total cover means it can't be targeted directly. "The obstacle might be
  // a low wall … or a creature, whether that creature is an enemy or a
  // friend": a creature in the way is the one kind the map can see, so that
  // is half cover by itself. Walls and trees are the DM's, on the buttons
  // under the targets — for this attacker and target, this turn.
  _covers: {},
  _coverKey(c, t){ return this._turnKey() + '|' + c.id + '>' + t.id; },
  // The creature standing between the two on the map, if one does: its token
  // crosses the line from the attacker's centre to the target's.
  _coverAuto(c, t){
    const A = this._tokenFor(c), B = this._tokenFor(t); if (!A || !B) return null;
    const m = this._map(), unit = (this._cs() || 50) * (m.gridType === 'hex' ? Math.sqrt(3) / 2 : 1);
    const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy; if (!L2) return null;
    for (const o of this._order()){
      if (o.id === c.id || o.id === t.id || o.dead) continue;
      const k = this._tokenFor(o); if (!k || k === A || k === B || k.dead) continue;
      const sz = +k.size || 1; if (sz < 1) continue;      // a Tiny creature hides nobody
      const u = ((k.x - A.x) * dx + (k.y - A.y) * dy) / L2;
      if (u <= 0 || u >= 1) continue;
      if (Math.hypot(A.x + u * dx - k.x, A.y + u * dy - k.y) < sz * unit * 0.4) return o;
    }
    return null;
  },
  // Walls on the map, by the Dungeon Master's Guide's way on a grid: from
  // the corner of the attacker's square that does best, lines to the four
  // corners of the target's square — one or two blocked is half cover, three
  // or four three-quarters, and all four from every corner total cover. (A
  // big creature: whichever of its squares does best. Corners sit a hair
  // inside their square, so a wall drawn along a grid line isn't "touching"
  // a corner and missed.) → 0, 2, 5 or 'total'. Squares only.
  _wallCover(c, t){ return this._wallCoverAt(this._tokenFor(c), this._tokenFor(t)); },
  // The same between two places ({x, y, size}): where a creature was, say.
  _wallCoverAt(A, T){
    if (!A || !T || A.x == null || T.x == null || typeof sktSightSrc !== 'function') return 0;
    const m = this._map(); if (m.gridType === 'hex') return 0;
    const S = sktSightSrc(m); if (!S.walls.length) return 0;
    const cs = this._cs(), h = cs / 2 - cs * 0.05;
    const squares = k => { const s = Math.max(1, Math.round(+k.size || 1)), out = []; for (let i = 0; i < s; i++) for (let j = 0; j < s; j++) out.push([k.x + (i - (s - 1) / 2) * cs, k.y + (j - (s - 1) / 2) * cs]); return out; };
    const corners = q => [[q[0] - h, q[1] - h], [q[0] + h, q[1] - h], [q[0] + h, q[1] + h], [q[0] - h, q[1] + h]];
    let best = 4;
    for (const sa of squares(A)) for (const ca of corners(sa)) for (const sb of squares(T)){
      let n = 0; for (const cb of corners(sb)) if (sktWallBetween(S, ca[0], ca[1], cb[0], cb[1])) n++;
      if (n < best){ best = n; if (!best) return 0; }
    }
    return best >= 4 ? 'total' : best >= 3 ? 5 : 2;
  },
  // → { ac, total, why, auto, ignored } for attack `a` (optional) by c on t.
  _coverFor(c, t, a){
    if (!c || !t) return { ac: 0 };
    const set = this._covers[this._coverKey(c, t)];
    let v = set, why = '', auto = false;
    if (set == null && sktRuleOn('cover')){
      // The map's own say: a creature in the way (half), walls (by the lines) — the more of the two.
      const o = this._coverAuto(c, t), w = this._wallCover(c, t);
      if (w === 'total') return { ac: 0, total: true, why: 'a wall in the way', auto: true };
      v = Math.max(o ? 2 : 0, w || 0);
      if (v){ why = w && w >= (o ? 2 : 0) ? 'a wall in the way' : o.name + ' in the way'; auto = true; }
    }
    if (v === 'total') return { ac: 0, total: true, why: 'total cover' };
    // Sharpshooter (a ranged weapon) and Spell Sniper (a spell attack) ignore
    // half and three-quarters cover.
    if (v && a && c.isPC){
      const fl = (((this._partyOf(c) || {}).sheet) || {}).featureList || [];
      const has = n => fl.some(f => f && f.name === n);
      const ig = a.spell ? (has('Spell Sniper') ? 'Spell Sniper' : '') : a.ranged ? (has('Sharpshooter') ? 'Sharpshooter' : '') : '';
      if (ig) return { ac: 0, ignored: ig, why };
    }
    return { ac: v || 0, why, auto };
  },
  _coverNote(cov){
    if (!cov) return '';
    if (cov.ignored) return 'cover ignored (' + cov.ignored + ')';
    return cov.ac ? (cov.ac === 5 ? '¾' : '½') + ' cover +' + cov.ac + ' AC' + (cov.why ? ' (' + cov.why + ')' : '') : '';
  },
  _renderCover(c){
    const t = this._armed && this._order().find(x => x.id === this._armed);
    if (!c || !t || t.id === c.id) return '';
    const set = this._covers[this._coverKey(c, t)];
    const cov = this._coverFor(c, t), cur = cov.total ? 'total' : cov.ac;
    const b = (v, label, title) => `<button class="btn small ${String(cur) === String(v) ? 'primary' : ''}" data-tv="cover" data-v="${v}" title="${title}">${label}</button>`;
    return `<div class="tv-cover"><span class="tv-cover-l">Cover</span>
      ${b(0, 'None', 'No cover')}${b(2, '½', 'Half cover: +2 AC and Dexterity saves — a low wall, furniture, a creature in the way')}${b(5, '¾', 'Three-quarters cover: +5 AC and Dexterity saves — an arrow slit, a thick tree trunk')}${b('total', 'Total', 'Total cover: it can&rsquo;t be targeted directly')}
      ${cov.auto ? `<span class="tv-cover-why">${esc(cov.why)}</span>` : set != null ? '<button class="tv-cover-why tv-cover-auto" data-tv="cover" data-v="auto" title="Let the map decide again">set by hand ✕</button>' : ''}</div>`;
  },
  _renderTargets(c){
    const rows = this._targetOrder(c).map(t => {
      const pct = t.hpMax ? Math.max(0, (t.hp / t.hpMax) * 100) : 0;
      const col = pct <= 0 ? '#5a3a3a' : pct < 35 ? 'var(--danger)' : pct < 75 ? 'var(--warning)' : 'var(--success)';
      // A creature holding an unspent reaction that could ANSWER an attack is
      // worth seeing before you commit, not only once the prompt appears.
      // Everyone has Opportunity Attack, so flagging that would mark the table.
      // The R pip is now a CONTROL, not a badge. Reactions could only be
      // spent in answer to a hit this panel had rolled — so a Counterspell, a
      // Shield against something narrated rather than rolled, a Sentinel, a
      // Hellish Rebuke after a trap, all left the tracker believing the
      // reaction was still in hand. And a table where not everyone runs the
      // app needs the DM able to spend one on a player's behalf at any point,
      // not only when a prompt happens to be up.
      const rx = this._reactionsFor(t);
      const r = rx.length
        ? `<span class="tv-pip-r ${t.reactionUsed ? 'spent' : ''}" data-tv="rx" data-id="${esc(t.id)}"
                 role="button" tabindex="0" title="${t.reactionUsed
                   ? esc(t.name) + ' has used their reaction — click to give it back'
                   : 'Spend ' + esc(t.name) + '&rsquo;s reaction'}">R</span>`
        : '';
      return `<button class="tv-tgt ${this._armed === t.id ? 'armed' : ''} ${(t.hp || 0) <= 0 || t.dead ? 'down' : ''}" data-tv="arm" data-id="${esc(t.id)}"
                      aria-pressed="${this._armed === t.id}">
        <span class="tv-tgt-row">
          <span class="tv-tgt-name"><span class="tv-tgt-nm" title="${esc(t.name)}">${esc(t.name)}</span>${r}</span>
          <span class="tv-tgt-hp">${t.hp}/${t.hpMax}</span>
          <span class="tv-tgt-ac">${ICO('i-shield')}${sktAcOf(t) ?? '–'}</span>
        </span>
        ${(tags => tags.length ? `<span class="tv-tgt-tags">${tags.map(esc).join(' · ')}</span>` : '')([
          // How far from whoever is acting, off the map: who's in reach at a glance.
          (ft => ft == null ? '' : ft + ' ft')(c ? this._ftBetween(c, t) : null),
          ...(t.conditions || []), t.dodging ? 'Dodging' : '', t.hidden ? 'Hidden' : ''].filter(Boolean))}
        <span class="tv-hpbar"><i style="width:${pct}%;background:${col}"></i></span>
      </button>`;
    }).join('');
    return '<h4>Target</h4>' + (rows || '<div class="tv-act-line">No one else in the fight.</div>') + this._renderCover(c);
  },

  // The reaction picker, opened from a target's R pip. Spends the reaction and
  // pays whatever it costs — no damage maths, because there is no hit here to
  // modify: this is the economy and the resource, which is exactly the part
  // the tracker can get wrong on its own.
  _renderRxMenu(){
    const id = this._rxMenu; if (!id) return '';
    const who = this._order().find(c => c.id === id); if (!who) return '';
    if (who.reactionUsed){
      return `<div class="tv-react tv-rxmenu">
        <div class="tv-rxmenu-l">${esc(who.name)} — reaction spent</div>
        <button class="btn" data-tv="rxback" data-id="${esc(id)}">Give it back</button>
        <button class="btn" data-tv="rxclose">Close</button>
      </div>`;
    }
    const rows = this._reactionsFor(who).map(r => {
      const cost = this._costLabel(who, r);
      const problem = this._costProblem(who, r);
      return `<button class="btn ${problem ? 'tv-cant' : ''}" data-tv="rxuse"
              data-id="${esc(id)}" data-key="${esc(r.key)}" ${problem ? 'disabled' : ''}
              title="${esc(r.note || '')}">${esc(r.name)}
        <span class="tv-react-cost">${problem ? '· ' + esc(problem) : (cost ? '· ' + esc(cost) : '')}</span>
      </button>`;
    }).join('');
    return `<div class="tv-react tv-rxmenu">
      <div class="tv-rxmenu-l">${esc(who.name)}&rsquo;s reaction</div>
      ${rows}
      <button class="btn" data-tv="rxuse" data-id="${esc(id)}" data-key="__other"
              title="Something this panel doesn't model — spends the reaction and logs it">Something else</button>
      <button class="btn" data-tv="rxclose">Close</button>
    </div>`;
  },

  // Spend a reaction with no pending hit attached. _useReaction can't do this
  // — it exists to modify an attack in flight and returns early without one.
  _spendReactionFor(id, key){
    const who = this._order().find(c => c.id === id); if (!who) return;
    if (who.reactionUsed){ this._setResult(`<span class="dim">${esc(who.name)} has already reacted.</span>`, true); return; }
    let label = 'a reaction', fm = '';
    if (key !== '__other'){
      const r = this._reactionsFor(who).find(x => x.key === key); if (!r) return;
      const problem = this._costProblem(who, r);
      if (problem){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(problem)}.</span>`, true); this._render(); return; }
      const spent = this._payCost(who, r);
      label = r.name + (spent ? ` · ${spent}` : '');
      fm = r.from === 'stat block' ? r.note : '';
    }
    this._snapshot(`${who.name} · ${label}`);
    who.reactionUsed = true;
    // (Drelnza's Move: "moves up to her speed without provoking opportunity attacks")
    fm = fm ? this._grantFreeMove(who, fm) : '';
    this._rxMenu = null;
    this._log.unshift(`<strong>${esc(who.name)}</strong> — ${esc(label)}`);
    this._setResult(`<strong>${esc(who.name)}</strong> uses their reaction — ${esc(label)}${esc(fm)}.`, true);
    save(); panelDefs.combat?._render?.(); this._render();
  },
  _renderAdjust(){
    const a = this._order().find(x => x.id === this._armed);
    return `<span class="tv-adjust-name">${a ? esc(a.name) : 'Pick a target'}</span>
      <button class="btn tv-adj-dmg" data-tv="adj" data-sign="-1" ${a ? '' : 'disabled'} title="Take this many hit points off">Damage</button>
      <input class="tv-in" data-tvadj="amt" type="number" value="5" style="width:46px" aria-label="Amount">
      <button class="btn tv-adj-heal" data-tv="adj" data-sign="1" ${a ? '' : 'disabled'} title="Give this many hit points back">Heal</button>`;
  },

  // The DM's fight with creatures in it and no one's turn yet.
  _preFight(){ return !state.activeCombatantId && (state.combatants || []).length > 0 && !document.body.classList.contains('player-mode'); },
  _renderTurnline(c){
    if (this._preFight()) return 'Not started — <b>Start the fight</b> rolls the monsters’ initiative, and the first in the order goes';
    const o = this._order();
    const i = o.findIndex(x => x.id === (c && c.id));
    // Past the fallen, as End turn goes: a monster at 0 HP has no turn.
    const CT = panelDefs.combat, noTurn = x => !!(CT && typeof CT._noTurn === 'function' && CT._noTurn(x));
    let n = null;
    for (let k = 1; k <= o.length && !n; k++){ const x = o[(i + k) % o.length]; if (!noTurn(x) || k === o.length) n = x; }
    const turn = this._turnOf();
    if (c && turn && c.id !== turn.id)
      return `Acting as <b>${esc(c.name)}</b>, off-turn · it is <b>${esc(turn.name)}</b>'s turn`;
    // Every foe at 0: the fight's over but the tracker doesn't know. The
    // saved fight of 2026-12 sat at round 3 with all three monsters down.
    // The DM's one tap to end it (asked first, undoable); players see none.
    const foes = o.filter(x => this._sideOf(x) === 'foe');
    if (foes.length && foes.every(x => (x.hp || 0) <= 0) && !document.body.classList.contains('player-mode') && CT && typeof CT._askEndCombat === 'function')
      return `Every foe is down <button class="btn small primary tv-endfight" data-tv="endfight">End the fight</button>`;
    // Another day's fight, never ended: the same one tap.
    const old = document.body.classList.contains('player-mode') ? 0 : sktFightStale();
    if (old && CT && typeof CT._askEndCombat === 'function')
      return `Last played ${esc(sktFightDay(old))} <button class="btn small primary tv-endfight" data-tv="endfight">End the fight</button>`;
    return `Next up <b>${esc(n ? n.name : '—')}</b>`;
  },
  _renderLog(){
    return this._log.length
      ? this._log.slice(0, 8).map(l => `<div class="tv-log-line">${l}</div>`).join('')
      : '';
  },

  // Only a PLACEHOLDER. _render rewrites the whole panel's innerHTML, which
  // destroyed and rebuilt the map every time — and a full render happens on
  // every combat change, so a single point of damage tore down the
  // background, the canvas and every token and painted them again. That is
  // the flash. The real element is built once by _mapEl() and swapped back
  // into this slot afterwards, so the art is never detached at all.
  _renderMap(){ return '<div data-tvmapslot></div>'; },

  // The map element itself, created once and kept across renders.
  // .tv-map-rot carries the map's rotation, so the art, the pencil strokes
  // and the tokens turn together — exactly as the battle map's own stage
  // does. The hint stays outside it, because a caption reading bottom-to-top
  // helps nobody.
  _mapEl(){
    if (!this._mapNode){
      const d = document.createElement('div');
      d.className = 'tv-map';
      d.innerHTML = `<div class="tv-map-rot"><canvas class="tv-map-draw"></canvas></div>
        <div class="tv-map-grid"></div>
        <div class="tv-map-zoom">
          <button data-tv="mapzoom" data-d="-1" title="Zoom out — show more of the map" aria-label="Zoom out">−</button>
          <button data-tv="mapzoom" data-d="0" title="Back to framing the fight" aria-label="Fit to the fight">fit</button>
          <button data-tv="mapzoom" data-d="1" title="Zoom in on whoever is acting" aria-label="Zoom in">+</button>
        </div>
        <div class="tv-map-hint"></div>`;
      this._mapNode = d;
    }
    return this._mapNode;
  },

  // The parts of the map element that DO change per render, updated in place
  // rather than by rebuilding it.
  _refreshMapChrome(){
    const m = this._mapNode; if (!m) return;
    m.classList.toggle('big', !!this._mapBig);
    const z = this._mapZoom || 1;
    const rd = m.querySelector('.tv-map-zoom [data-d="0"]');
    if (rd){
      rd.textContent = z === 1 ? 'fit' : Math.round(z * 100) + '%';
      rd.classList.toggle('off', z === 1);
    }
    const h = m.querySelector('.tv-map-hint');
    if (h) h.textContent = this._mapHint(this._map().tokens.length);
  },
  // Enlarging on hover is a desktop affordance. On a phone the panel is
  // already one column and the map already 200px of a 390px screen, so the
  // "enlarged" version was a 210px-wide box thrown on top of the controls —
  // it cost more than it showed. 760px is the same breakpoint .tv-main uses
  // to go single-column, so the CSS and this agree about what "small" means.
  // The same width the one-column layout switches at (the tvroot container
  // query in main.css): the window's, not the screen's.
  _canExpandMap(){
    if (this._bodyW != null && this._bodyW > 0) return this._bodyW > 640;
    const r = this._body && this._body.querySelector('.tv-root');
    return r ? r.clientWidth > 640 : !matchMedia('(max-width: 760px)').matches;
  },
  _mapHint(onMap){
    if (!onMap) return 'no tokens on the battle map';
    if (this._mapBig) return 'drag a token — reach updates live, and leaving it provokes';
    if (!this._canExpandMap()) return 'drag a token — leaving reach provokes';
    // (a tablet has no hover: it said "hover" there too, until a redraw)
    return matchMedia('(pointer: coarse)').matches ? 'tap to enlarge' : 'hover to enlarge';
  },
  // Tokens are absolutely positioned from the real ones' stage coordinates, so
  // the thumbnail is a view of battlemap's data rather than a second copy.
  //
  // It iterates THE MAP'S tokens, not the initiative order. Walking the order
  // and looking up a token for each meant anything on the map without a
  // matching combatant simply wasn't drawn — on a real fight that left two
  // dots on an empty grid next to a battle map with eight creatures on it,
  // because monster tokens and their tracker entries don't always carry the
  // same name. A map that omits most of the map is worse than no map.
  _placeTokens(){
    const b = this._body; if (!b) return;
    const m = b.querySelector('.tv-map'); if (!m) return;
    // Dropping below the breakpoint with the map already enlarged — resizing
    // the window, or rotating a tablet — would otherwise strand it big.
    if (this._mapBig && !this._canExpandMap()){ this._mapBig = false; m.classList.remove('big'); }
    const rot = m.querySelector('.tv-map-rot') || m;
    // Reuse the existing token nodes when the map's roster hasn't changed.
    // Tearing down and rebuilding every node is fine once per render; at
    // pointermove rate during a pan it is a full layout thrash per frame, and
    // it also destroys the node the pointer is captured on.
    const existing = rot.querySelectorAll('.tv-tok');
    const sig = (this._map().tokens || []).map(t => t.id).join('|');
    const reuse = existing.length && sig === this._tokSig && sig !== '';
    if (!reuse){ existing.forEach(n => n.remove()); }
    this._tokSig = sig;
    const src = this._map(), vp = this._viewport();
    const cs = src.cs || 50;
    // Under a 90/270 rotation the rotated layer's own width and height are
    // the box's swapped, so everything inside is laid out against those and
    // the transform does the rest. transform-origin is the layer's centre, so
    // centring the swapped box inside the outer one lands it square.
    const deg = src.rotation || 0;
    const quarter = deg === 90 || deg === 270;
    // The box's size, measured once per width and enlarged-or-not (each read
    // forced a layout mid-render).
    const key = (this._bodyW || 0) + ':' + (this._mapBig ? 1 : 0);
    // …but never a size read while the box is still growing or shrinking: it
    // was cached part-way (560×168 on the way to 560×392), so the enlarged map
    // kept its art laid out for the small box and the bottom stayed empty, and
    // back small its tokens sat below the edge, out of sight. A size read
    // mid-transition is used once and measured again next time.
    const moving = this._mapMoving(m);
    if (moving || !this._mapBox || this._mapBox.key !== key || !this._mapBox.w){ this._mapBox = { key: moving ? null : key, w: m.clientWidth, h: m.clientHeight }; }
    const boxW = this._mapBox.w || 250, boxH = this._mapBox.h || 172;
    const W = quarter ? boxH : boxW, H = quarter ? boxW : boxH;
    // OVERDRAW. The layer is drawn larger than the window onto it, so a pan
    // slides pre-drawn map into view instead of blank edges — that is what
    // lets the drag be a composited transform rather than a repaint per
    // frame. Half a box in each direction is enough for any realistic flick
    // and costs one extra background paint per re-place, not per frame.
    const MX = Math.round(W * 0.5), MY = Math.round(H * 0.5);
    this._overdrawX = MX; this._overdrawY = MY;
    const LW = W + MX * 2, LH = H + MY * 2;
    rot.style.width = LW + 'px';
    rot.style.height = LH + 'px';
    rot.style.left = ((boxW - W) / 2 - MX) + 'px';
    rot.style.top  = ((boxH - H) / 2 - MY) + 'px';
    rot.style.transform = deg ? `rotate(${deg}deg)` : '';
    // ONE cell size for both axes, letterboxed. Fitting the viewport to the box
    // independently per axis would give rectangular cells, and a grid whose
    // squares aren't square misreports the one thing this map exists to show.
    const cell = Math.min(W / vp.w, H / vp.h);
    // The letterbox is measured against the VISIBLE box, then shifted by the
    // overdraw margin, so the viewport still lands centred in the window
    // while the layer extends past it on every side.
    const offX = (W - cell * vp.w) / 2 + MX, offY = (H - cell * vp.h) / 2 + MY;
    const k = cell / cs;                       // thumbnail px per stage px

    // The actual map art, positioned exactly as the battle map positions it:
    // natural size × bgMapScale, from stage origin. Without this the panel
    // drew an abstract grid beside a hex map of Ice Peak and called it the
    // same place.
    const B = this._bm();
    const img = this._artMode === 'off' ? null : this._bgImage();
    const hasArt = !!img;
    if (hasArt){
      const scale = src.bgScale || 1;
      const natW = (B && B._bgMapNaturalW) || img.naturalWidth;
      const natH = (B && B._bgMapNaturalH) || img.naturalHeight;
      const dispW = natW * scale * k, dispH = natH * scale * k;
      // A shared upload's path is a handle, not an address: its picture is
      // the one already loaded.
      const B2 = this._bm();
      const url = src.bgPath && !(B2 && B2._isSharedUpload && B2._isSharedUpload(src.bgPath)) ? assetUrl(src.bgPath) : img.src;
      rot.style.backgroundImage = `url("${url}")`;
      rot.style.backgroundRepeat = 'no-repeat';
      rot.style.backgroundSize = `${dispW}px ${dispH}px`;
      rot.style.backgroundPosition = `${offX - vp.x * cell}px ${offY - vp.y * cell}px`;
    } else {
      rot.style.backgroundImage = '';
      rot.style.backgroundSize = '';
      rot.style.backgroundPosition = '';
    }

    // Pencil annotations. Stored as {c:colour, s:width, p:[x1,y1,x2,y2,…]} in
    // stage pixels, so the same k and offsets the art uses put them in the
    // right place. They are the DM's own marks — a spell area, a line of
    // retreat — and the panel simply wasn't drawing them.
    this._drawStrokes(rot.querySelector('.tv-map-draw'), src, vp, cell, offX, offY, LW, LH);

    // The overlay grid is only ever right for a square grid with no art. A map
    // image carries its own grid — printed, and hex on this one — so drawing
    // squares over it produces two grids that disagree.
    const g = m.querySelector('.tv-map-grid');
    if (g){
      // Always hidden now: the canvas draws the grid for every case, over
      // the art included, and two grid implementations is one too many.
      const square = false;
      g.hidden = true;
      if (square){
        g.style.left = offX + 'px'; g.style.top = offY + 'px';
        g.style.width = (cell * vp.w) + 'px'; g.style.height = (cell * vp.h) + 'px';
        g.style.right = 'auto'; g.style.bottom = 'auto';
        g.style.backgroundSize = cell + 'px ' + cell + 'px';
      }
    }

    m.style.setProperty('--tok', Math.max(12, cell * 0.9) + 'px');
    const frag = document.createDocumentFragment();
    src.tokens.forEach((t, ti) => {
      const c = this._combatantForToken(t);
      const n = reuse ? existing[ti] : document.createElement('div');
      if (!n) return;
      const label = String((c && c.name) || t.label || '?').trim();
      // An ally that isn't a character (a summoned spirit, a griffon, Harshnag) is drawn as one of the party's.
      n.className = 'tv-tok ' + ((c ? c.isPC : t.isPC) ? 'pc ' : (c && this._sideOf(c) === 'party') ? 'ally ' : '')
        + (c && c.id === state.activeCombatantId ? 'cur ' : '')
        + (c && this._armed === c.id ? 'tgt ' : '')
        + (((c && (c.hp || 0) <= 0) || t.dead) ? 'dead ' : '')
        + (c ? '' : 'loose')
        // In the air (or under the ground): a dashed ring, the height on hover.
        + (+t.elev ? ' aloft' : '');
      if (c) n.dataset.tvtok = c.id;
      n.dataset.tvlabel = t.label || '';
      // A Large creature covers four squares and a Huge one nine, and the
      // battle map draws them that way — this panel drew every token the same
      // 12px dot, so the giant and the ogre in a Storm King fight looked like
      // the rogue. .tv-tok reads --tok for width, height AND its centring
      // margin, so one property per token is the whole change.
      //
      // Multiply the FLOORED base, not the raw cell size. There is a 12px
      // minimum so a token stays legible, and on a wide viewport the cell is
      // ~7px — so `max(12, cell*0.9*2)` floored a Large creature to the same
      // 12px as everyone else and the sizing did nothing at all. Scaling the
      // floor keeps the proportion true whatever the zoom.
      const sz = Math.max(1, t.size || 1);
      if (sz > 1) n.style.setProperty('--tok', Math.max(12, cell * 0.9) * sz + 'px');
      else n.style.removeProperty('--tok');   // (the same node when it was larger: a druid back from a Large form)
      n.title = label + (c ? ` — ${c.hp}/${c.hpMax}` : ' — not in the initiative order')
        + (+t.elev ? (t.elev > 0 ? ' · ' + t.elev + ' ft up' : ' · ' + (-t.elev) + ' ft down') : '');
      // The same face the battle map draws: the bestiary head-shot, the party
      // member's chosen glyph, or the class icon — through renderIcon(), which
      // is where the path repair and the emoji/SVG/image branching already
      // live. An initial is the fallback, not the design: a map of C, Z, N, U
      // asks you to remember which letter is which, and two of this party
      // start with Z.
      const art = t.portrait || t.icon;
      const dim = Math.max(12, cell * 0.9) * sz;
      if (art && typeof renderIcon === 'function'){
        n.innerHTML = renderIcon(art, label);
        n.classList.add('has-icon');
        // An emoji is TEXT, so it takes the class's fixed --fs-2xs and stays
        // tiny however big the disc gets — a 40px token with a 9px glyph
        // rattling around inside it. Images and SVG scale on their own; only
        // the text case needs telling. The battle map sizes its glyph off the
        // token diameter for the same reason.
        n.style.fontSize = Math.round(dim * 0.58) + 'px';
      } else {
        n.textContent = label.charAt(0).toUpperCase();
        n.style.fontSize = Math.round(Math.max(8, dim * 0.5)) + 'px';
      }
      // t.x/t.y are the token's CENTRE in stage pixels — that is the
      // convention the battle map stores (sktFreeCell returns cs/2 for the
      // first cell, and its own drop snaps to `floor(x/cs)*cs + cs/2`). The
      // extra half-cell here treated them as a corner, so every token was
      // drawn half a square down and to the right of where it stands: 3px at
      // this thumbnail's scale, enough to sit a creature off the road it is
      // standing on. `.tv-tok` already centres itself on this point with a
      // negative margin, so no half-cell belongs in the maths at all.
      n.style.left = (offX + ((t.x / cs) - vp.x) * cell) + 'px';
      n.style.top  = (offY + ((t.y / cs) - vp.y) * cell) + 'px';
      if (!reuse) frag.appendChild(n);
    });
    if (!reuse) rot.appendChild(frag);
  },

  // Pencil strokes onto the thumbnail's own canvas. Same k and offsets the
  // art uses, so a stroke lands on the same feature it was drawn over.
  _drawStrokes(cv, src, vp, cell, offX, offY, W, H){
    if (!cv) return;
    const list = src.drawings || [];
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // Assigning canvas.width REALLOCATES the backing store and resets every
    // bit of context state. During a pan the size never changes, so doing it
    // on each pointermove was the most expensive thing in the frame for no
    // effect at all. Only touch it when the box has genuinely resized.
    const wantW = Math.max(1, Math.round(W * dpr)), wantH = Math.max(1, Math.round(H * dpr));
    if (cv.width !== wantW || cv.height !== wantH){
      cv.width = wantW; cv.height = wantH;
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
    }
    const ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const cs = src.cs || 50, k = cell / cs;
    const px = v => offX + (v / cs - vp.x) * cell;
    const py = v => offY + (v / cs - vp.y) * cell;

    // The grid, drawn over the art the way the battle map draws its own. It
    // used to be suppressed whenever there was a map image, on the grounds
    // that the art carries a printed grid — but the printed one is invisible
    // at thumbnail scale, and on a hex map there was then no way to judge a
    // distance at all. Same geometry as the real map: same cell size, same
    // Align offset, and _drawHexGrid borrowed outright rather than a second
    // hex lattice that could disagree with the first.
    const gt = src.gridType || 'square';
    if (gt !== 'none'){
      ctx.save();
      // Stage pixels in, thumbnail pixels out — then everything below is in
      // the same coordinates the battle map uses.
      ctx.translate(offX - vp.x * cell, offY - vp.y * cell);
      ctx.scale(k, k);
      // Colour it the way the battle map does — from the ART's brightness,
      // and from the DM's own grid colour when they have set one. A fixed
      // white at 34% was invisible on this campaign's map: sea, snow and pale
      // tan, so a white grid over it painted 29,000 pixels nobody could see.
      // Same definition the battle map uses — see sktGridPaint. This used to
      // be a second, thinner implementation: it honoured gridColor but as raw
      // hex with no alpha, and ignored the Opacity and Width sliders outright,
      // so three of the grid controls did nothing to this panel.
      //
      // OUR image, not the battle map panel's _mapBgImage global. That global
      // is only set once the Battle Map has been opened, and this panel loads
      // its own copy precisely so it does not need that to have happened.
      const paint = (typeof sktGridPaint === 'function')
        ? sktGridPaint({
            gridColor: src.gridColor, gridOpacity: src.gridOpacity,
            gridWidth: src.gridWidth, k, crisp: false,
            artLum: (typeof _bgLuminance === 'function' && this._artMode !== 'off') ? _bgLuminance(this._bgImage()) : null,
          })
        : { color: 'rgba(255,255,255,.34)', lineWidth: 1 / k };
      ctx.strokeStyle = paint.color;
      ctx.lineWidth = paint.lineWidth;
      const SW = (src.cols || 24) * cs, SH = (src.rows || 18) * cs;
      const gx = (((src.gridOffsetX || 0) * (src.bgScale || 1)) % cs + cs) % cs;
      const gy = (((src.gridOffsetY || 0) * (src.bgScale || 1)) % cs + cs) % cs;

      // Draw only the part of the grid the canvas can actually show. The
      // whole stage here is 78x50 cells — 6,332 hexes, each a six-segment
      // stroked path — to fill a window onto 17x12 of them, and it was
      // redrawn on every re-place: 5.1ms of a 7.6ms frame, two thirds of the
      // cost, for geometry outside the box. Invert the transform to find the
      // stage rectangle under the canvas, clamp it to the map, and hand that
      // to the same drawing code.
      const tx = offX - vp.x * cell, ty = offY - vp.y * cell;
      const x0 = Math.max(0, Math.min(SW, (0 - tx) / k));
      const y0 = Math.max(0, Math.min(SH, (0 - ty) / k));
      const x1 = Math.max(0, Math.min(SW, (W - tx) / k));
      const y1 = Math.max(0, Math.min(SH, (H - ty) / k));
      const gw = x1 - x0, gh = y1 - y0;
      if (gw > 0 && gh > 0){
        // Shift the origin to that rectangle and carry the lattice phase with
        // it. _drawHexGrid starts at floor(-offX/colStep), so a negative
        // offset is fine and a hex still lands at gx + n*colStep in stage
        // space — the same squares as before, just none of the off-screen ones.
        ctx.translate(x0, y0);
        const B = this._bm();
        if (gt === 'hex' && B && typeof B._drawHexGrid === 'function'){
          B._drawHexGrid(ctx, cs, gw, gh, gx - x0, gy - y0);
        } else if (gt !== 'hex') {
          const fx = gx + Math.ceil((x0 - gx) / cs) * cs - x0;
          const fy = gy + Math.ceil((y0 - gy) / cs) * cs - y0;
          ctx.beginPath();
          for (let x = fx; x <= gw + .01; x += cs){ ctx.moveTo(x, 0); ctx.lineTo(x, gh); }
          for (let y = fy; y <= gh + .01; y += cs){ ctx.moveTo(0, y); ctx.lineTo(gw, y); }
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    if (!list.length) return;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    list.forEach(s => {
      const p = s && s.p; if (!p || p.length < 4) return;
      ctx.strokeStyle = s.c || '#ff4040';
      // Widths are stage px; scaled down they vanish, so keep a hairline floor.
      ctx.lineWidth = Math.max(0.75, (s.s || 4) * k);
      ctx.beginPath();
      ctx.moveTo(px(p[0]), py(p[1]));
      for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(px(p[i]), py(p[i + 1]));
      ctx.stroke();
    });
  },

  _renderPending(){
    const o = this._pending;
    // The manual reaction picker lands HERE, in the same full-width strip a
    // pushed reaction uses, rather than under the target list — that column
    // scrolls, so the menu opened out of sight and clicking R looked like it
    // did nothing at all.
    if (!o && this._rxMenu) return this._renderRxMenu();
    if (!o) return '<div class="tv-react" hidden></div>';
    if (o.kind === 'move'){
      const opts = o.rows.map(w => `<button class="btn" data-tv="oa" data-id="${esc(w.id)}"
          title="${esc(w.name)} had ${esc(o.mover.name)} within ${this._reachOf(w)} ft">
          <span class="tv-react-who">${esc(w.name)}</span>Opportunity Attack</button>`).join('');
      return `<div class="tv-react"><span class="tv-react-l">Opportunity attack?</span>
        <span class="tv-react-note">${esc(o.mover.name)} moved ${o.moved} ft, out of reach</span>
        ${opts}<button class="btn primary" data-tv="oa" data-id="">No reaction</button></div>`;
    }
    const rows = this._gatherReactions(o);
    const opts = rows.map(({ who, r, ft, problem }) => {
      let preview = '';
      if (r.when === 'damage' && r.halve) preview = ` → ${Math.floor(o.dmg / 2)}`;
      if (r.when === 'damage' && r.reduce) preview = ` −${r.reduce[0]}d${r.reduce[1]}`;
      if (r.when === 'damage' && r.ownDice && r.dice) preview = ' −' + r.dice;
      if (r.when === 'damage' && r.zero) preview = ' → 0';
      if (r.when === 'damage' && r.parry) preview = ' −superiority die';
      if (r.when === 'damage' && r.deflect) preview = ' −1d10+' + this._deflectBonus(who).n;
      if (r.when === 'tohit' && r.ac)     preview = ` AC +${r.ac}`;
      if (r.when === 'tohit' && r.acDie)  preview = ` AC +d${r.acDie}`;
      if (r.when === 'tohit' && r.die)    preview = ` −d${r.die}`;
      if (r.when === 'tohit' && r.disadv) preview = ' disadv';
      if (r.when === 'tohit' && r.reroll) preview = ' reroll';
      const mine = who.id === o.target.id;
      const cost = this._costLabel(who, r);
      const far = mine || ft == null ? '' : ` ${ft} ft`;
      return `<button class="btn ${problem ? 'tv-cant' : ''}" data-tv="react" data-who="${esc(who.id)}"
                      data-key="${esc(r.key)}" ${problem ? 'disabled' : ''} title="${esc(r.note || '')}">
        ${mine ? '' : `<span class="tv-react-who">${esc(who.name)}</span>`}${esc(r.name)}${preview}
        <span class="tv-react-cost">${problem ? '· ' + esc(problem) : (cost ? '· ' + esc(cost) : '')}${esc(far)}</span>
      </button>`;
    }).join('');
    const waiting = state.prompt && state.prompt.id === this._promptId && !state.prompt.answer
      ? `<span class="tv-waiting">${ICO('i-monitor')}asked ${esc(state.prompt.offers.map(x => x.who)
          .filter((v, i, a) => a.indexOf(v) === i).join(', '))}</span>` : '';
    return `<div class="tv-react"><span class="tv-react-l">Reaction?</span>${waiting}
      <span class="tv-react-note">${esc(o.target.name)} ${o.hit ? `takes ${esc(this._dmgWords(o))}` : 'was missed'}${
        o.total == null ? '' : ` — ${o.total} vs AC ${(sktAcOf(o.target) || 0) + (o.acBonus || 0)}${o.hitNote ? ' · ' + esc(o.hitNote) : ''}`}</span>
      ${opts}
      <button class="btn primary" data-tv="react" data-who="" data-key="__none">${o.hit ? `Take ${o.dmg}` : 'Let it miss'}</button>
    </div>`;
  },

  // "7 piercing + 18 poison", as the hit line has it: the reaction prompt said
  // "25 piercing" and hid the poison, which is what decides a resistance.
  _dmgWords(o){
    const ps = (o.parts || []).filter(p => p && p.amt);
    return ps.length > 1 ? ps.map(p => p.amt + ' ' + (p.type || 'damage')).join(' + ') : o.dmg + ' ' + (o.type || 'damage');
  },
  _setResult(html, live){ this._result = html; this._resultLive = !!live; },

  // ─── One step back ────────────────────────────────────────────────────────
  // Everything here writes through to the tracker and the party, so a misclick
  // on Roll was permanent and had to be unpicked with the −/+ stepper and
  // arithmetic. One snapshot, taken before a whole attack resolves, so undo
  // rewinds the attack AND any reaction spent answering it — the two are one
  // decision at the table and should be one step here.
  _snapshot(label){
    const snap = this._capture(label);
    if (typeof sktUndoRecordCustom === 'function'){
      let after = null;
      sktUndoRecordCustom(label,
        () => { after = this._capture(label); after.pushes = this._pushesSince(snap.pushN); this._restore(snap); this._unpush(after.pushes); },
        () => { if (after){ this._restore(after, 'redid'); this._unpush(after.pushes, true); } },
        { quiet: true });
    } else this._undo = snap;
  },
  // The tokens a hit or a save moved (a push, a pull, a Reel), put back with it
  // — unless they've been dragged somewhere since.
  _pushesSince(n){ const B = this._bm(); return ((B && B._pushes) || []).filter(p => p.n > (n || 0)); },
  _unpush(list, redo){
    const B = this._bm(); if (!B || !(list || []).length) return;
    (redo ? list : list.slice().reverse()).forEach(p => {
      const t = (B._tokens || []).find(x => x && x.id === p.id), a = redo ? [p.x, p.y] : [p.tx, p.ty], b = redo ? [p.tx, p.ty] : [p.x, p.y];
      if (t && Math.abs(t.x - a[0]) < 2 && Math.abs(t.y - a[1]) < 2){ t.x = b[0]; t.y = b[1]; }
    });
    B._pushes = (B._pushes || []).filter(p => !list.includes(p)); if (redo) B._pushes = B._pushes.concat(list);
    B._saveSettling(); B._renderTokens();
  },
  // What a roll left on the screen to answer: a hit's save line, a
  // character's after-hit offers, a miss's rescue. Copied so a snapshot is
  // never changed by what happens after it.
  _copyPrompts(src){
    const m = src.miss;
    return {
      onHits: JSON.parse(JSON.stringify(src.onHits || [])),
      hit: src.hit ? JSON.parse(JSON.stringify(src.hit)) : null,
      miss: m ? Object.assign({}, m, { used: (m.used || []).slice(), o: Object.assign({}, m.o, { parts: (m.o.parts || []).map(x => ({ ...x })) }) }) : null,
    };
  },
  _capture(label){
    return {
      label,
      prompts: this._copyPrompts({ onHits: this._onHits, hit: this._lastPcHit, miss: this._lastPcMiss }),
      glog: this._tvLogGet(),
      round: state.combatRound, active: state.activeCombatantId, pushN: (this._bm() || {})._pushN || 0,
      combat: this._order().map(c => ({
        id:c.id, hp:c.hp, tempHp:c.tempHp, dead:c.dead,
        // (a Polymorph that ended with the hit: its stat block, name and all)
        poly: c.poly ? JSON.parse(JSON.stringify(c.poly)) : undefined, ...Object.fromEntries(['name', '_slug', '_source', 'size', 'portrait', '_immune', '_resist', '_vulnerable', 'legendaryMax', 'legendaryUsed', 'lrMax', 'lrUsed'].map(k => [k, c[k]])), stable:c.stable, reactionUsed:c.reactionUsed, ac:c.ac, shieldAc:c.shieldAc,
        actionUsed:c.actionUsed, bonusUsed:c.bonusUsed, dodging:c.dodging, dashes:c.dashes || 0, pounce:c.pounce || null, tshift:c.tshift ? {...c.tshift} : null, freeMove:c.freeMove ? {...c.freeMove} : null, stood:c.stood || 0, aimed:c.aimed ? {...c.aimed} : null, readied:c.readied ? {...c.readied} : null,
        // (a Help used by the roll being undone, and a hiding creature's
        // cover blown by it, come back with it)
        disengaged:c.disengaged, helping:c.helping ? {...c.helping} : null, hidden:c.hidden ? {...c.hidden} : null,
        conditions:(c.conditions || []).slice(), grappledBy:c.grappledBy ? {...c.grappledBy} : null, condDots:c.condDots ? JSON.parse(JSON.stringify(c.condDots)) : undefined, swallowedBy:c.swallowedBy ? JSON.parse(JSON.stringify(c.swallowedBy)) : null, ongoing:c.ongoing ? JSON.parse(JSON.stringify(c.ongoing)) : undefined, insideHit:c.insideHit ? {...c.insideHit} : undefined,
        // (a Life Drain's lowered maximum, and a condition's timer)
        hpMax:c.hpMax, hpMaxNormal:c.hpMaxNormal, hpMaxNote:c.hpMaxNote, scoreLoss:c.scoreLoss,
        confused: c.confused ? {...c.confused} : undefined,
        // (the chips too: Aid's hit points went and its chip stayed, to take them off twice)
        images: c.images,
        buffs: c.buffs ? JSON.parse(JSON.stringify(c.buffs)) : undefined,
        condTimers: c.condTimers ? JSON.parse(JSON.stringify(c.condTimers)) : undefined,
        ancestral:c.ancestral ? {...c.ancestral} : undefined, distracted:c.distracted ? {...c.distracted} : undefined, mocked:c.mocked ? {...c.mocked} : undefined, marks:c.marks ? JSON.parse(JSON.stringify(c.marks)) : undefined, legendaryUsed:c.legendaryUsed, legOnce:c.legOnce ? c.legOnce.slice() : undefined, lrUsed:c.lrUsed, concentration:c.concentration, vex:c.vex ? {...c.vex} : undefined, sapped:c.sapped ? {...c.sapped} : undefined, slowed:c.slowed ? {...c.slowed} : undefined, outlined:c.outlined ? {...c.outlined} : undefined, dispOff:c.dispOff ? {...c.dispOff} : undefined, dispAtk:c.dispAtk || undefined, averse:c.averse ? {...c.averse} : undefined, reckless:c.reckless ? {...c.reckless} : undefined, auraDone:c.auraDone ? {...c.auraDone} : undefined, charged:c.charged ? {...c.charged} : undefined, advNext:c.advNext ? {...c.advNext} : undefined, charmedBy:c.charmedBy ? {...c.charmedBy} : undefined, frightenedBy:c.frightenedBy ? {...c.frightenedBy} : undefined, extraDmgTurn:c.extraDmgTurn, onceTurn:c.onceTurn ? {...c.onceTurn} : undefined,
        deathSaves: c.deathSaves ? {...c.deathSaves} : c.deathSaves,
        rechargeSpent: (c.rechargeSpent || []).slice(),
        usesSpent: c.usesSpent ? {...c.usesSpent} : undefined, usesRound: c.usesRound ? {...c.usesRound} : undefined, slotsUsed: c.slotsUsed ? {...c.slotsUsed} : undefined,
      })),
      party: (state.party || []).map(p => ({
        // hp was missing here, so undoing damage to a PC put the combatant
        // back and left the party card on the damaged number — the same two
        // records disagreeing that reconcilePcHp() exists to stop, arriving
        // through the undo door instead.
        id:p.id, tempHp:p.tempHp, hp:p.hp, hpMax:p.hpMax, hpMaxNormal:p.hpMaxNormal, hpMaxNote:p.hpMaxNote, exhaustion:p.exhaustion, scoreLoss:p.scoreLoss,
        // Damage to a wild-shaped druid drains the BEAST pool, and dropping
        // the beast to 0 clears the form outright — neither was undoable.
        wildshape: p.wildshape ? {...p.wildshape} : p.wildshape,
        resources: (p.resources || []).map(r => ({...r})),
        sheet: p.sheet && p.sheet.spellSlots ? JSON.parse(JSON.stringify(p.sheet.spellSlots)) : null,
        // the dice a character holds: Bardic Inspiration, Heroic Inspiration
        bardicInspiration: p.bardicInspiration, bardicFrom: p.bardicFrom, inspiration: p.inspiration,
        // the Hit Point Dice (Speedy Recovery spends one)
        hitDice: p.hitDice ? JSON.parse(JSON.stringify(p.hitDice)) : p.hitDice,
        // a Rage, a feature's switch, a concentration: an undone Bladesong
        // takes its AC with it
        rage: !!p.rage, rageRounds: p.rageRounds, active: p.active ? {...p.active} : null, concentration: p.concentration || null,
        castReq: p.castReq ? JSON.parse(JSON.stringify(p.castReq)) : null,
      })),
    };
  },
  _undoLast(){
    const u = this._undo; if (!u) return;
    this._restore(u);
  },
  _restore(u, verb){
    u.combat.forEach(s => {
      const c = this._order().find(x => x.id === s.id);
      if (c) Object.assign(c, s);
    });
    u.party.forEach(s => {
      const p = (state.party || []).find(x => x.id === s.id);
      if (!p) return;
      p.tempHp = s.tempHp;
      p.hp = s.hp; p.hpMax = s.hpMax;
      if (typeof s.hpMaxNormal === 'number'){ p.hpMaxNormal = s.hpMaxNormal; p.hpMaxNote = s.hpMaxNote; }
      else { delete p.hpMaxNormal; delete p.hpMaxNote; }
      if (s.exhaustion != null) p.exhaustion = s.exhaustion; else delete p.exhaustion;
      if (s.scoreLoss) p.scoreLoss = s.scoreLoss; else delete p.scoreLoss;
      p.wildshape = s.wildshape ? {...s.wildshape} : s.wildshape;
      p.resources = s.resources.map(r => ({...r}));
      if (s.sheet && p.sheet) p.sheet.spellSlots = s.sheet;
      if ('bardicInspiration' in s){ p.bardicInspiration = s.bardicInspiration; p.bardicFrom = s.bardicFrom; p.inspiration = s.inspiration; }
      if ('hitDice' in s && s.hitDice) p.hitDice = JSON.parse(JSON.stringify(s.hitDice));
      if ('active' in s){ p.rage = s.rage; p.rageRounds = s.rageRounds; p.active = s.active ? {...s.active} : null; p.concentration = s.concentration; }
      // (a spell's card used up by what's undone, back; one that came since stays)
      if (s.castReq) p.castReq = JSON.parse(JSON.stringify(s.castReq)).concat((p.castReq || []).filter(r => !s.castReq.some(q => q.id === r.id)));
    });
    state.combatRound = u.round;
    state.activeCombatantId = u.active;
    if (u.glog) this._tvLogSet(u.glog);
    // The prompts as they stood: an undone hit takes its Sneak Attack offer
    // and its save line with it; an undone rescue brings the miss back.
    if (u.prompts){
      const pr = this._copyPrompts(u.prompts);
      this._onHits = pr.onHits; this._lastPcHit = pr.hit; this._lastPcMiss = pr.miss;
      if (pr.miss && pr.miss.o && pr.miss.o.target) pr.miss.o.target = this._order().find(x => x.id === pr.miss.o.target.id) || pr.miss.o.target;
    }
    this._log.unshift(`<span style="opacity:.7">${verb || 'undid'} — ${esc(u.label)}</span>`);
    this._setResult(`<span class="dim">${verb === 'redid' ? 'Redone' : 'Undone'}: ${esc(u.label)}.</span>`);
    this._undo = null;
    this._pending = null;
    save();
    panelDefs.combat?._render?.(); panelDefs.party?._render?.();
    this._render();
  },

  // ─── Resolving an attack ──────────────────────────────────────────────────
  // A hit is held un-committed only when someone actually has an unused
  // reaction that could change it, so the common case stays two clicks.
  _resolve(o){
    o.kind = 'hit';
    if (o.hit && this._gatherReactions(o).length){ this._pending = o; this._publishPrompt(o); this._render(); return; }
    this._commit(o, null);
  },

  // ─── Pushed reactions ─────────────────────────────────────────────────────
  // The reason the rest of this exists. Everything needed was already here —
  // the derivation knows who can react and what it costs, the spend already
  // writes to shared state — so the only new thing is a place to put the
  // question and a way to hear the answer.
  //
  // One prompt at a time, matching what the DM's own bar already does: the
  // first reaction answered resolves the hit. Three decisions, stated because
  // they are rulings rather than mechanics:
  //
  //   Two players could answer     → first write wins, exactly as the first
  //                                  shout at the table would.
  //   DM commits while they decide → the prompt is cleared, and a late answer
  //                                  carrying a stale id is dropped.
  //   The DM's tab goes away       → a prompt older than five minutes is
  //                                  ignored, so nobody is left staring at a
  //                                  question that will never be answered.
  _publishPrompt(o){
    const rows = this._gatherReactions(o).filter(r => r.who.isPC && !r.problem);
    if (!rows.length){ return; }          // nobody's phone can answer this one
    state.prompt = {
      id: 'p_' + (typeof uid === 'function' ? uid() : String(Math.random()).slice(2)),
      ts: Date.now(),
      attacker: o.attacker, label: o.label,
      target: { id: o.target.id, name: o.target.name },
      hit: !!o.hit, total: o.total, ac: sktAcOf(o.target), dmg: o.dmg, type: o.type || '', dmgText: this._dmgWords(o),
      offers: rows.map(({ who, r, ft }) => ({
        pcId: who.id, who: who.name, key: r.key, name: r.name,
        note: r.note || '', cost: this._costLabel(who, r) || '',
        ft: who.id === o.target.id ? 0 : ft,
        preview: r.when === 'damage' && r.halve ? `${o.dmg} → ${Math.floor(o.dmg / 2)}`
               : r.when === 'damage' && r.reduce ? `−${r.reduce[0]}d${r.reduce[1]}`
               : r.when === 'damage' && r.ownDice && r.dice ? '−' + r.dice
               : r.when === 'damage' && r.parry ? '−superiority die'
               : r.when === 'damage' && r.deflect ? '−1d10+' + this._deflectBonus(who).n
               : r.when === 'tohit' && r.ac ? `AC +${r.ac}`
               : r.when === 'tohit' && r.acDie ? `AC +d${r.acDie}`
               : r.when === 'tohit' && r.disadv ? 'disadvantage'
               : r.when === 'tohit' && r.reroll ? 'reroll'
               : r.when === 'tohit' && r.die ? `−d${r.die}` : '',
      })),
      answer: null,
    };
    this._promptId = state.prompt.id;
    save();
  },
  _clearPrompt(){
    if (!state.prompt) { this._promptId = null; return; }
    state.prompt = null;
    this._promptId = null;
    save();
  },
  // Called by the sync layer whenever the prompt key changes, from either end.
  _onPromptChange(){
    const p = state.prompt;
    if (!p || !p.answer) { if (this._body) this._render(); return; }
    // A late answer to a prompt this panel has already moved past.
    if (!this._pending || this._pending.kind !== 'hit' || p.id !== this._promptId){
      this._clearPrompt(); return;
    }
    // Too old to still be the question being asked. The five-minute rule was
    // written down as a property of the system but only ever enforced on the
    // PHONE, in paMyOffers — and the phone is not the side that applies the
    // damage. A client that skipped the check, or an answer delayed in the
    // sync, would have been honoured here however stale.
    const MAX_AGE = (typeof PA_PROMPT_MAX_AGE !== 'undefined') ? PA_PROMPT_MAX_AGE : 5 * 60 * 1000;
    if (p.ts && Date.now() - p.ts > MAX_AGE){
      this._log.unshift('<span style="opacity:.7">a reaction answer arrived too late to count</span>');
      this._clearPrompt(); return;
    }
    const a = p.answer;
    this._promptId = null;
    state.prompt = null;                  // cleared before applying, so the
    this._log.unshift(                    // apply's own save() ships it away
      `<strong>${esc(a.who || 'A player')}</strong> answered from their own screen`);
    this._useReaction(a.pcId, a.key);
  },
  // A monster's attack on a character, a line in the game log: the players
  // saw their hit points drop on their phones and nothing said by what.
  // "Hill Giant · Greatclub → Zoey · 18 · hit, 21 vs AC 16 · bludgeoning ·
  // 47 → 29 HP". With the combat not shared with the players it stays on
  // this screen, as the DM's hidden rolls do. Marked tv so an undo here
  // takes the line back out (_tvLogSet).
  _logOnPc(o, t, res){
    if (typeof sktLogAdd !== 'function' || !t || !t.isPC || o.pcAtk || o.wsAtk) return;
    const at = this._order().find(x => x.id === o.attackerId);
    if (at && at.isPC) return;
    const shared = typeof sktCanonShared === 'function' ? sktCanonShared(state.sharedPanels) : (state.sharedPanels || []);
    const vs = o.total == null ? '' : o.total + ' vs AC ' + ((sktAcOf(t) || 0) + (o.acBonus || 0));
    const bits = res.miss ? ['missed', vs ? 'rolled ' + vs : '']
      : [o.save ? (o.failText != null ? (o.failText ? 'failed: ' + o.failText : 'saved') : 'save') : (o.crit ? 'critical hit' : 'hit') + (vs ? ', ' + vs : ''),
         res.types || '', res.before !== res.after ? res.before + ' → ' + res.after + ' HP' : ''];
    sktLogAdd({ who: o.attacker || 'Monster', from: 'dm', target: t.id, tv: 1, kind: 'note',
      label: String(o.label || 'Attack').replace(/\s*\((?:failed|saved)\)$/, '') + ' → ' + t.name,
      total: res.miss ? 'Miss' : String(res.taken), crit: (!res.miss && o.crit) || undefined,
      text: bits.filter(Boolean).join(' · ') }, !shared.includes('combat'));
  },
  // The game log's Turn View lines, for a snapshot, and put back as they
  // were: an undone hit's line goes, a redone one's comes back.
  _tvLogGet(){ return typeof sktLogEntries === 'function' ? sktLogEntries().filter(e => e.tv).map(e => Object.assign({}, e)) : null; },
  _tvLogSet(list){
    if (!list || typeof _sktLogRead !== 'function') return;
    const want = new Map(list.map(e => [e.id, e]));
    [[SKT_LOG_KEY, false], [SKT_LOG_PRIVATE_KEY, true]].forEach(([k, hid]) => {
      const cur = _sktLogRead(k), has = new Set(cur.map(e => e.id));
      const out = cur.filter(e => !e.tv || want.has(e.id))
        .concat(list.filter(e => !!e.hidden === hid && !has.has(e.id)))
        .sort((a, b) => (a.at || 0) - (b.at || 0));
      if (out.length !== cur.length || out.some((e, i) => e.id !== cur[i].id)) try { localStorage.setItem(k, JSON.stringify(out)); } catch(e){}
    });
    if (typeof sktLogChanged === 'function') sktLogChanged();
  },
  _commit(o, usedName){
    this._clearPrompt();          // whatever happens next, the question is closed
    const t = o.target;
    const tag = usedName ? ` <span class="dim">(${esc(usedName)})</span>` : '';
    if (o.hit && (o.pcAtk || o.phone) && o.mastery){ const mn = this._masteryOnHit(o, t); if (mn) o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + mn; }
    // (a 2014 displacer beast's Displacement: "If it is hit by an attack, this trait is disrupted until the end of its next turn")
    if (o.hit && !o.save && t) this._blurBreak(t, 'hit');
    if (o.hit && (o.pcAtk || o.phone) && o.hitOutline && (t.hp || 0) > 0){ t.outlined = { by: o.attackerId, name: o.attacker, left: state.activeCombatantId === o.attackerId ? 2 : 1 }; o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + t.name + ' sheds dim light and can’t benefit from being invisible until the end of ' + o.attacker + '’s next turn'; }
    // A monster's hit that slows: its feet off the target's Speed, until the
    // start of the attacker's next turn (cleared as that turn begins) or the
    // end of the target's or the attacker's next turn (counted down as each
    // of that one's turns ends). Only the damage was dealt.
    if (o.hit && o.slowHit && (t.hp || 0) > 0){
      const sh = o.slowHit, endId = sh.whose === 'target' ? t.id : o.attackerId;
      t.slowed = sh.at === 'start' ? { by: sh.whose === 'target' ? t.id : o.attackerId, ft: sh.ft } : { endBy: endId, left: state.activeCombatantId === endId ? 2 : 1, ft: sh.ft };
      o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + t.name + '’s speed −' + sh.ft + ' ft until the ' + sh.at + ' of ' + (sh.whose === 'target' ? 'its' : o.attacker + '’s') + ' next turn';
    }
    // A monster's hit that throws the target back (a fire giant's hammer):
    // the token moved straight away, as a Shove's is; and one that leaves it
    // at disadvantage on its next attack (Vicious Mockery's mark, spent by
    // that attack or gone as its next turn ends).
    if (o.hit && o.pushHit && (t.hp || 0) > 0){
      const SZ = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
      const tSize = String(t.isPC ? (((this._partyOf(t) || {}).sheet || {}).size || 'Medium') : ((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium')).toLowerCase().split(/\s/)[0];
      if (!o.pushHit.max || SZ.indexOf(tSize) <= SZ.indexOf(o.pushHit.max)){
        const B = this._bm(), tt = this._tokenFor(t), src = this._order().find(x => x.id === o.attackerId), ct = src && this._tokenFor(src);
        const on = B && B._body && tt && ct && typeof B.pushToken === 'function', ft = on ? B.pushToken(tt.id, { x: ct.x, y: ct.y, size: ct.size || 1 }, o.pushHit.ft, true) : 0;
        o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + t.name + ' ' + this._movedTxt(o.pushHit.ft, ft, on);
      }
    }
    if (o.hit && o.disNext && (t.hp || 0) > 0){ t.mocked = { by: o.attackerId, name: o.attacker, spell: o.label }; o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + t.name + ' has disadvantage on its next attack'; }
    // (a pirate captain's Rapier: advantage on its own next attack this turn)
    if (o.hit && o.charge){ const at = this._order().find(x => x.id === o.attackerId); if (at) at.charged = undefined; }
    if (o.hit && o.advNext){ const at = this._order().find(x => x.id === o.attackerId); if (at){ at.advNext = { turn: this._turnKey(), name: o.label }; o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + at.name + ' has advantage on its next attack this turn'; } }
    // Guiding Bolt, a worg's bite: whoever attacks it next has advantage.
    if (o.hit && o.advHit && (t.hp || 0) > 0){ t.distracted = Object.assign({ by: o.attackerId, name: o.attacker, any: o.attacker + '’s ' + o.label }, o.advHit === 'end' ? { left: state.activeCombatantId === o.attackerId ? 2 : 1 } : {}); o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + 'the next attack on ' + t.name + ' has advantage'; }
    if (o.hit && (o.pcAtk || o.phone) && o.hitSlow && (t.hp || 0) > 0){ t.slowed = { by: o.attackerId }; o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + t.name + '’s speed −10 ft until the start of ' + o.attacker + '’s next turn'; }
    if (o.hit && (o.pcAtk || o.phone) && o.stopRx && (t.hp || 0) > 0 && panelDefs.combat._inflictCond(t, { cond: o.stopRx, dur: { kind: 'start-next', left: 1 } }) === 'applied') o.hitNote = (o.hitNote ? o.hitNote + ' · ' : '') + o.stopRx.toLowerCase() + ' until the start of ' + t.name + '’s next turn';
    // A save has no attack roll, so there is no "18 vs AC 16" to show.
    const vs = o.total == null ? (o.phone && o.hitNote ? ` <span class="dim">${esc(o.hitNote)}</span>` : '')
      // (the AC it had to beat: cover and a Shield included)
      : ` <strong>${o.total}</strong> <span class="dim">vs AC ${(sktAcOf(t) || 0) + (o.acBonus || 0)}${o.hitNote ? ' · ' + esc(o.hitNote) : ''}</span>`;
    this._pending = null;
    this._lastPcMiss = null;
    if (!o.hit){
      // A character's miss: a held die might still turn it (_pcMissOptions).
      if (o.pcAtk && o.nat != null) this._lastPcMiss = { turn: this._turnKey(), used: [], o: Object.assign({}, o, { parts: (o.parts || []).map(x => ({ ...x })) }) };
      this._setResult(`<span class="miss">Miss</span> — ${esc(o.label)} vs ${esc(t.name)}:${vs}${tag}`, true);
      this._log.unshift(`<strong>${esc(o.attacker)}</strong> missed <strong>${esc(t.name)}</strong> with ${esc(o.label)}${usedName ? ' — ' + esc(usedName) : ''}`);
      this._logOnPc(o, t, { miss: true });
      this._sentinelCheck(o, t);
      save();
      if (o.queued && this._queue){ this._queue.misses++; this._advanceQueue(); return; }
      this._render(); return;
    }
    const before = t.hp;
    this._applyDamage(t, o.parts || [{ amt: o.dmg, type: o.type }], o.magical, o.crit);
    const after = (this._order().find(x => x.id === t.id) || t).hp;
    const breakdown = o.detail ? ` <span class="dim">[${esc(o.detail)}]</span>` : '';
    // Set by _applyDamage a moment ago, one entry per damage type that was
    // resisted, doubled or ignored.
    const notes = (this._lastDmgNotes || []).join(' · ');
    const noteTag = notes ? ` <span class="tv-dmg-note">${esc(notes)}</span>` : '';
    // Every type, not just the first: "22 piercing" hid the fire half.
    const dmgText = (o.parts && o.parts.length > 1)
      ? o.parts.filter(p => p.amt).map(p => `${p.amt} ${esc(p.type)}`).join(' + ')
      // (a save that does something other than damage — a stone golem's Slow:
      // what a failure does, said for the DM to apply)
      : o.failText != null ? (o.failText ? 'fails — ' + esc(o.failText) : 'saves')
      : (o.parts && !o.parts.length && !o.dmg) ? 'no damage'
      : `${o.dmg} ${esc(o.type || 'damage')}`;
    this._setResult(`<span class="${o.crit ? 'crit' : o.save ? 'dim' : 'hit'}">${
        o.crit ? 'Critical hit' : o.save ? 'Save' : 'Hit'}</span> —
      ${esc(o.label)} vs ${esc(t.name)}:${vs}${vs ? ' ·' : ''}
      <strong>${dmgText}</strong>${breakdown}${tag}
      <span class="dim">· ${esc(t.name)} ${before} → ${after}</span>${noteTag}`, true);
    // The whole derivation, in the line that persists.
    //
    // The result line above has always shown the dice, but it is replaced by
    // the next thing that happens; the log is what a DM scrolls back through
    // when someone asks why the barbarian only took seven. So it carries the
    // roll, the reason the total changed, and the number actually taken —
    // which until now had to be worked out from the hit points either side.
    // Damage taken after resist/immune/vulnerable — NOT hit points lost.
    // Those differ whenever temp HP or a wild-shape beast pool is in the
    // way, and 5e is clear that soaked damage is still damage taken (it is
    // what triggers a concentration save, which is why the tracker already
    // computed this figure).
    const taken = this._lastDmgTaken != null ? this._lastDmgTaken : (before - after);
    // Only when it differs from what was rolled. On an ordinary hit the two
    // are the same number and printing it twice is noise.
    const appliedTxt = (taken !== o.dmg) ? ` → <strong>${taken}</strong> taken` : '';
    // Whatever stood between the damage and the hit points.
    const soaked = taken - (before - after);
    const soakTxt = soaked > 0
      ? ` <span style="opacity:.85">· ${soaked} soaked by ${this._wsOf(t) ? 'beast HP' : 'temp HP'}</span>`
      : '';
    // Same de-duplication as the note: with one damage type the line
    // already says "17 bludgeoning", so "[bludgeoning 5+8+4]" beside it
    // repeats the word. With several the type is what separates the rolls.
    const rollRaw = (o.parts && o.parts.length > 1)
      ? (o.detail || '')
      : String(o.detail || '').replace(/^[a-z]+\s+/i, '');
    const rollTxt = rollRaw ? ` <span style="opacity:.6">[${esc(rollRaw)}]</span>` : '';
    if (o.failText != null) this._log.unshift(`<strong>${esc(o.attacker)}</strong> — ${esc(String(o.label || '').replace(/\s*\((?:failed|saved)\)$/, ''))}: <strong>${esc(t.name)}</strong> ${dmgText}`);
    else this._log.unshift(`<strong>${esc(o.attacker)}</strong> hit <strong>${esc(t.name)}</strong> for <strong>${dmgText}</strong>${o.crit ? ' (crit)' : ''}${rollTxt}${usedName ? ' — ' + esc(usedName) : ''}${notes ? ' <span style="opacity:.85">· ' + esc(notes) + '</span>' : ''}${appliedTxt}${soakTxt} <span style="opacity:.7">· ${before} → ${after}</span>`);
    this._logOnPc(o, t, { taken, before, after,
      types: (o.parts && o.parts.length > 1) ? o.parts.filter(p => p.amt).map(p => p.amt + ' ' + p.type).join(' + ') : (o.failText != null || !taken ? '' : (o.type || '')) });
    if (o.onHit && !o.save) this._queueOnHit(o);
    if (o.charge && o.charge.cond && o.charge.dc) this._queueOnHit({ onHit: { cond: o.charge.cond, dc: o.charge.dc, ability: o.charge.ability }, target: t, attacker: o.attacker, attackerId: o.attackerId, label: o.label + ' (' + (o.charge.trait || 'Charge') + ')' });
    if (before > 0 && after <= 0) this._darkBlessing(o.attackerId, t);
    if (o.noHeal && after > 0){ panelDefs.combat._noHealing(t.id, o.noHeal, { id: o.attackerId, name: o.attacker }); this._setResultAppend(` <span class="tv-dmg-note">${esc(t.name)} can’t regain hit points ${o.noHeal.kind === 'rounds' ? 'for a minute' : 'until the ' + o.noHeal.kind.split('-')[0] + ' of ' + (o.noHeal.src ? esc(o.attacker) + '’s' : 'its') + ' next turn'}</span>`); }
    if (o.venom && before > 0 && after <= 0 && panelDefs.combat._venomed(t.id)) this._setResultAppend(` <span class="tv-dmg-note">${esc(t.name)} is stable, and poisoned and paralyzed for an hour</span>`);
    // Sentinel's Halt: an opportunity attack's hit stops the creature.
    if (o.halt && typeof sktMoveKey === 'function'){ t.halted = sktMoveKey(); this._setResultAppend(` <span class="tv-dmg-note">Sentinel: ${esc(t.name)}’s Speed is 0 for the rest of this turn</span>`); }
    this._sentinelCheck(o, t);
    if (before > 0 && after <= 0) this._hexCurseEnds(t);
    this._hitBack(o, t);
    this._rampageHint(o, t, before, after);
    this._splitHint(o, t, before, after);
    this._corrodeHint(o, t);
    // A character's hit: the damage their features add, one click away.
    if (o.pcAtk || o.wsAtk) this._lastPcHit = { turn: this._turnKey(), atkId: o.attackerId, tgtId: t.id, crit: !!o.crit, mode: o.mode || 0,
      ranged: !!o.ranged, thrown: !!o.thrown, spell: !!o.spellAtk, props: o.props || null, type: o.type || '', magical: !!o.magical, label: o.label, used: [], mastery: o.mastery || '',
      wDice: o.wDice || null, wSum: o.wSum, wName: o.label,
      // a beast form's attack; a Strength attack; Brutal Strike's roll; and
      // whether the target was already hurt before this hit (Hunter's Prey)
      ws: !!o.wsAtk, str: !!o.str, brutal: !!o.brutal, hpBefore: before, hpMaxT: t.hpMax, total: o.total,
      // a hit from Flurry of Blows (Open Hand Technique)
      flurry: !!(o.queued && this._queue && this._queue.label === 'Flurry of Blows') };
    if (o.queued && this._queue){ this._queue.hits++; this._advanceQueue(); return; }
    this._render();
  },
  // A body that hurts what hits it in melee: "A creature that touches the
  // azer or hits it with a melee attack while within 5 feet of it takes 5
  // (1d10) fire damage" (an azer's Heated Body, a fire elemental's Fire Form,
  // a frost worm's Freezing Body, a balor's Fire Aura — 38 stat blocks).
  // The hitter took nothing.  → { name, ft, dice, type } or null
  _hitBackOf(t){
    // A character's Fire Shield: 2d8 of the one it's made of.
    const on = (t && t.isPC && (this._partyOf(t) || {}).active) || {}, fs = on['Fire Shield'];
    if (fs) return { name: 'Fire Shield', ft: 5, dice: '2d8', type: on['Fire Shield:opt'] === 'Chill' ? 'cold' : 'fire' };
    const C = panelDefs.combat; if (!t || t.isPC || !C || typeof C.statBlockFor !== 'function') return null;
    const e = C.statBlockFor(t), raw = e && (e._raw || e);
    for (const x of [].concat((raw && raw.special_abilities) || [], (raw && raw.trait) || [])){
      const d = String((x && (x.desc || x.text)) || '');
      const m = /\bhits? (?:it|them|the [^.]*?) with a melee attack while (?:it is )?within (\d+) (?:feet|ft\.?) of (?:it|them)\b[^.]*?\btakes? (?:\d+ \()?(\d+d\d+(?:\s*[+\-]\s*\d+)?)\)? (acid|cold|fire|force|lightning|necrotic|poison|psychic|radiant|thunder|piercing|slashing|bludgeoning) damage/i.exec(d);
      if (m) return { name: String(x.name || '').replace(/\s*\(.*$/, ''), ft: +m[1], dice: m[2].replace(/\s+/g, ''), type: m[3].toLowerCase() };
    }
    return null;
  },
  // …applied to the attacker after a melee hit from within that distance
  // (when the map knows it; trusted when it doesn't).
  // Armor of Agathys: to whoever hits them in melee, while they have the
  // temporary hit points.
  _agathys(t){
    const p = t && t.isPC ? this._partyOf(t) : null, K = 'Armor of Agathys';
    return p && (p.active || {})[K] && +p.tempHp > 0 ? { name: K, ft: Infinity, dice: String(p.active[K + ':opt'] || 5), type: 'cold' } : null;
  },
  _hitBack(o, t){
    const f = this._frost && t && this._frost.id === t.id ? this._frost.on : null; this._frost = null;
    [t && this._hitBackOf(t), f].filter(Boolean).forEach(hb => this._hitBackBy(o, t, hb));
  },
  _hitBackBy(o, t, hb){
    if (!o || !o.hit || o.total == null || o.ranged || o.thrown || !t) return;
    const atk = this._order().find(x => x.id === o.attackerId);
    if (!atk || atk.id === t.id) return;
    const ft = this._ftBetween(atk, t); if (ft != null && ft > hb.ft) return;
    const r = this._roll(hb.dice);
    this._applyDamage(atk, [{ amt: r.total, type: hb.type }], false, false);
    const took = this._lastDmgTaken, note = (this._lastDmgNotes || []).join(', ');
    const txt = `<strong>${esc(atk.name)}</strong> takes <strong>${took} ${esc(hb.type)}</strong> from ${esc(t.name)}’s ${esc(hb.name)} <span class="dim">(${esc(hb.dice)}${/d/.test(hb.dice) ? ': ' + esc(r.detail) : ''}${note ? ' · ' + esc(note) : ''})</span>`;
    this._setResultAppend(' <span class="tv-dmg-note">' + txt + '</span>'); this._log.unshift(txt);
  },
  // Hexblade's Curse (XGE): on the creature picked when it was used, while
  // the curse is on.
  _hexCursed(c, t){
    const m = c && t && (c.marks || {}).hexc, p = c && c.isPC ? this._partyOf(c) : null;
    return !!(m && m.tgt === t.id && p && (p.active || {})['Hexblade\'s Curse']);
  },
  // The curse on, on another creature still up: that creature's name.
  _hexElsewhere(c, t){
    const m = c && t && (c.marks || {}).hexc, p = c && c.isPC ? this._partyOf(c) : null;
    if (!m || m.tgt === t.id || !p || !(p.active || {})['Hexblade\'s Curse']) return '';
    return this._order().some(x => x.id === m.tgt && (x.hp || 0) > 0) ? m.name : '';
  },
  // "If the cursed target dies, you regain hit points equal to your warlock
  // level + your Charisma modifier (minimum of 1)" — and the curse ends.
  _hexCurseEnds(t){
    this._order().forEach(w => {
      const m = (w.marks || {}).hexc, p = w.isPC ? this._partyOf(w) : null;
      if (!m || m.tgt !== t.id || !p || !(p.active || {})['Hexblade\'s Curse']) return;
      const lvl = (((p.sheet || {}).classLevels || []).find(x => x && x.cls === 'warlock') || {}).level || +p.level || 1;
      const n = Math.max(1, lvl + Math.floor((((p.abilities || {}).cha || 10) - 10) / 2));
      const C = panelDefs.combat, i = state.combatants.indexOf(w), was = w.hp || 0;
      if (C && i >= 0 && typeof C._applyHpDelta === 'function') C._applyHpDelta(i, n, null);
      const now = (state.combatants[i] || w).hp || 0;
      const rec = this._partyOf(w) || p, a2 = Object.assign({}, rec.active); delete a2['Hexblade\'s Curse'];
      rec.active = Object.keys(a2).length ? a2 : null;
      w.marks = Object.assign({}, w.marks); delete w.marks.hexc;
      this._log.unshift(`<strong>${esc(w.name)}</strong> — Hexblade’s Curse: ${esc(t.name)} dies, +${Math.max(0, now - was)} hit points; the curse ends`);
      this._setResultAppend(` <span class="tv-dmg-note">${esc(w.name)} — Hexblade’s Curse: +${Math.max(0, now - was)} hit points</span>`);
    });
  },
  // Dark One's Blessing (a Fiend warlock): an enemy dropped to 0 — by the
  // warlock, or (2024) by anyone while it is within 10 ft of them — gives
  // temporary hit points, CHA + warlock level (at least 1).
  _darkBlessing(atkId, t){
    (state.party || []).forEach(p => {
      if (!((p.sheet || {}).featureList || []).some(f => f && f.name === 'Dark One\'s Blessing' && !f.info)) return;
      const w = this._order().find(x => x.isPC && this._partyOf(x) === p); if (!w || w.id === t.id || (w.hp || 0) <= 0 || this._sideOf(w) === this._sideOf(t)) return;
      const near = this._edOf(w) !== '2014' && (() => { const ft = this._ftBetween(w, t); return ft != null && ft <= 10; })();
      if (w.id !== atkId && !near) return;
      const lvl = ((p.sheet.classLevels || []).find(x => x && x.cls === 'warlock') || {}).level || +p.level || 1;
      const n = Math.max(1, Math.floor((((p.abilities || {}).cha || 10) - 10) / 2) + lvl);
      if ((+p.tempHp || 0) >= n) return;
      p.tempHp = n;
      this._log.unshift(`<strong>${esc(p.name)}</strong> — Dark One’s Blessing: ${n} temporary hit points (${esc(t.name)} dropped)`);
      this._setResultAppend(` <span class="tv-dmg-note">${esc(p.name)} — Dark One’s Blessing: ${n} temporary hit points</span>`);
    });
  },
  // Straight through the Combat Tracker, so resistances, immunities,
  // concentration checks, death saves and the party write-back all happen
  // exactly as they do when the damage is typed in there by hand.
  //
  // ONE CALL PER TYPE, which is not a detail. A young red dragon's bite is
  // 2d10+6 piercing PLUS 1d6 fire; _applyHpDelta resolves resistance against
  // the single type it is handed, so passing the sum under one label applied
  // the target's fire resistance to the piercing as well, or to neither. The
  // first version of this rolled both parts correctly and then threw the
  // second away — 17 piercing + 5 fire went in as "22 piercing".
  // How a creature takes a damage type: 0 immune, 1 resistant, 2 plainly,
  // 3 vulnerable — its stat block's lists (a character's, the party
  // record's), for a choice of type made in its favour or against it.
  _typeRank(t, type){
    if (!t) return 2;
    const C = panelDefs.combat, ty = String(type || '').toLowerCase();
    let src = t;
    if (t.isPC){ const p = this._partyOf(t) || {}; src = { _immune: p.immunities, _resist: p.resistances, _vulnerable: p.vulnerabilities }; }
    else if (t._immune === undefined && t._resist === undefined && t._vulnerable === undefined && C && typeof C.statBlockFor === 'function') src = C.statBlockFor(t) || t;
    const has = arr => typeof sktAnyResistApplies === 'function' && !!arr && sktAnyResistApplies(arr, ty, {});
    return has(src._immune) ? 0 : has(src._resist) ? 1 : has(src._vulnerable) ? 3 : 2;
  },
  _applyDamage(target, parts, magical, crit){
    const C = panelDefs.combat; if (!C) return;
    const prev = C._lastAtkProp, prevCrit = C._lastAtkCrit;
    C._lastAtkProp = magical ? 'magical' : null;
    C._lastAtkCrit = !!crit;
    // The blow as a whole, for what reads "the damage taken" (Undead Fortitude).
    this._frost = { id: target.id, on: this._agathys(target) };   // (as it was when the hit landed)
    const prevBlow = C._blow, prevBond = C._bondHold, bond = C._bondHold = {};   // (its parts, shared as one)
    C._blow = { id: target.id, total: parts.reduce((n, p) => n + (+p.amt || 0), 0), radiant: parts.some(p => String(p.type || '').toLowerCase() === 'radiant' && p.amt > 0) };
    this._applying = true;
    try {
      this._lastDmgNotes = [];
      this._lastDmgTaken = 0;
      this._lastDmgByType = {};
      parts.forEach(p => {
        const i = this._order().indexOf(target);   // re-find: the list can shift
        if (i < 0 || !p.amt) return;
        C._lastDamageNote = '';
        C._lastDamageTaken = 0;
        // A resistance this blow alone gives (Ancestral Protectors): the
        // damage step's own, so it doesn't stack with one the target has.
        const tgt0 = this._order()[i];
        if (p.resistOnce && tgt0) tgt0._resistOnce = p.resistOnce;
        // (Pyromancer's Fury: "ignores resistance to fire damage")
        if (p.ignoreRes && tgt0) tgt0._ignoreRes = String(p.type || '').toLowerCase();
        try { C._applyHpDelta(i, -p.amt, p.type || null); } finally { if (tgt0){ delete tgt0._resistOnce; delete tgt0._ignoreRes; } }
        // Only the notes that explain a CHANGED number. A plain
        // "(slashing)" says nothing the line does not already say.
        this._lastDmgTaken += (C._lastDamageTaken || 0);
        const ty = String(p.type || '').toLowerCase();
        this._lastDmgByType[ty] = (this._lastDmgByType[ty] || 0) + (C._lastDamageTaken || 0);
        const n = String(C._lastDamageNote || '');
        if (/resist|immune|vulnerable|½|×2|rage/i.test(n)){
          // Drop the leading damage type when there is only one part: the
          // line already says "14 bludgeoning", and "bludgeoning — rage
          // resist" beside it reads as a stutter. With several parts the
          // type is the only thing telling the piercing note apart from the
          // fire one, so it stays.
          let t = n.replace(/^\(|\)$/g, '');
          if (parts.length < 2) t = t.replace(/^[a-z]+\s+—\s+/i, '');
          if (this._lastDmgNotes.indexOf(t) < 0) this._lastDmgNotes.push(t);
        }
      });
    } finally { C._lastAtkProp = prev; C._lastAtkCrit = prevCrit; C._blow = prevBlow; this._applying = false; C._bondHold = prevBond; }
    Object.keys(bond).forEach(id => { const c = this._order().find(x => x.id === id), s = c && C._bondShare(c, bond[id]); if (s) this._lastDmgNotes.push(s); });
    C._render?.();
  },
  // Damage parts, kept in step with the total. A reaction that halves the
  // damage halves each type — 5e halves "the attack's damage", and halving
  // per part is also what keeps the per-type application above honest.
  _scaleParts(o, fn){
    o.parts = (o.parts || [{ amt: o.dmg, type: o.type }]).map(p => ({ ...p, amt: fn(p.amt) }));
    o.dmg = o.parts.reduce((s, p) => s + p.amt, 0);
  },
  // A flat reduction (Spirit Shield's 2d6) comes off the largest part first.
  // 5e doesn't say how to split a reduction across damage types; taking it
  // off the biggest is the common ruling and the one that can't produce a
  // negative part.
  _reduceParts(o, n){
    o.parts = (o.parts || [{ amt: o.dmg, type: o.type }]).map(p => ({ ...p }));
    o.parts.sort((a, b) => b.amt - a.amt);
    let left = n;
    o.parts.forEach(p => { const take = Math.min(p.amt, left); p.amt -= take; left -= take; });
    o.dmg = o.parts.reduce((s, p) => s + p.amt, 0);
  },

  // Deflect Attacks / Deflect Missiles: 1d10 + Dexterity modifier + monk level.
  _deflectBonus(who){
    const p = this._partyOf(who) || {}, sh = p.sheet || {};
    const cl = (sh.classLevels || []).find(x => x && x.cls === 'monk');
    const lv = cl ? +cl.level || 0 : (+p.level || 1);
    const dex = Math.floor((((p.abilities || {}).dex) || 10) / 2) - 5;
    return { dex, lv, n: dex + lv };
  },
  _deflectRoll(who){
    const b = this._deflectBonus(who), d = this._d(10);
    return { total: d + b.n, detail: `d10 ${d} + ${b.dex} Dex + ${b.lv} monk = ${d + b.n}` };
  },
  // A strike back is the reaction as it always was (its AC, if it has one;
  // the hit committed), and then its attack at the one that swung — on a
  // miss only, when it says so.
  _useReaction(whoId, key){
    const o = this._pending, who = this._order().find(c => c.id === whoId);
    const r = o && o.kind === 'hit' && who ? this._reactionsFor(who).find(x => x.key === key) : null;
    const had = !!(who && who.reactionUsed);
    this._useReaction0(whoId, key);
    // (Nafas's Zephyr Step: "In response to being hit … moves up to half his flying speed without provoking")
    if (r && r.from === 'stat block' && !had && who.reactionUsed){ const fm = this._grantFreeMove(who, r.note); if (fm){ this._setResultAppend(` <span class="dim">·${esc(fm.replace(/^ — /, ' '))}</span>`); save(); this._render(); } }
    if (!r || !r.counter || had || !who.reactionUsed || this._pending === o) return;
    this._counterStrike(who, r, o);
  },
  _counterStrike(who, r, o){
    const ctr = r.counter, atk = this._order().find(x => x.id === o.attackerId);
    const me = this._order().find(x => x.id === who.id) || who;
    if (!atk || (atk.hp || 0) <= 0 || (me.hp || 0) <= 0 || this._incap(me)) return;
    const ai = this._counterAi(me, ctr); if (ai < 0) return;
    const a = this._attacksFor(me)[ai];
    if (ctr.onMiss && o.hit){ this._setResultAppend(` <span class="dim">· it hit: no ${esc(a.name)} back (${esc(r.name)} answers a miss)</span>`); this._render(); return; }
    const prev = this._result;
    this._rollAttack(ai, { attacker: me, target: atk, reaction: true, mode: ctr.adv ? 1 : 0, label: a.name + ' (' + r.name + ')' });
    if (!this._pending && prev && this._result !== prev){ this._result = prev + '<br>' + this._result; this._render(); }
  },
  _useReaction0(whoId, key){
    const o = this._pending; if (!o || o.kind !== 'hit') return;
    const who = this._order().find(c => c.id === whoId);
    let r = who && this._reactionsFor(who).find(x => x.key === key);
    if (!r) return;
    // (five times the slot's level: the lowest slot that stops it all, else the biggest left)
    if (r.cut && r.cut.slotX){
      const want = Math.max(1, Math.min(9, Math.ceil((o.dmg || 0) / r.cut.slotX)));
      let got = this._slot(who, want);
      for (let l = want - 1; !got && l >= 1; l--) got = this._slot(who, l);
      r = Object.assign({}, r, { slotCost: got ? got.lvl : 1 });
    }
    const problem = this._costProblem(who, r);
    if (problem){ this._setResult(`<span class="dim">${esc(who.name)} can't — ${esc(problem)}.</span>`, true); this._render(); return; }
    if (!r.noReaction) who.reactionUsed = true;
    const spent = this._payCost(who, r);
    const by = (who.id === o.target.id ? r.name : `${who.name}'s ${r.name}`) + (spent ? ` · ${spent}` : '');

    if (r.when === 'damage' && r.rebuke){
      // the hit as it was, then the rebuke on the attacker
      this._commit(o, by);
      const atk = this._order().find(x => x.id === o.attackerId), C = panelDefs.combat, rp = this._partyOf(who);
      if (!atk || !C) return;
      const lvl = +((/\bL(\d)/.exec(spent || '') || [])[1]) || 1, k = r.rebuke;
      const n = k.dice ? k.dice + Math.max(0, lvl - 1) * (k.per || 0) : 0;
      let dmg = 0, det = []; for (let i = 0; i < n; i++){ const d = this._d(k.die); dmg += d; det.push(d); }
      // (damage equal to a class level: the class's own, or the character's)
      if (k.flat){ const cl = ((((rp || {}).sheet || {}).classLevels) || []).find(x => x && x.cls === k.flat); dmg = cl ? +cl.level || 0 : (+(rp || {}).level || 1); det = [k.flat + ' level ' + dmg]; }
      // (a species' free cast: its own ability's DC — a tiefling fighter has no spell DC)
      const rsh = ((rp || {}).sheet || {}), spAb = /^free/.test(spent || '') && rsh.speciesSpells && rsh.speciesSpells.ability;
      const dc = spAb ? 8 + (+rsh.profBonus || 2) + Math.floor(((((rp || {}).abilities || {})[spAb]) || 10) / 2) - 5 : (parseInt(rsh.spellSaveDc, 10) || 13);
      const sv = k.ab ? C.rollSave(atk, k.ab, dc, { spell: true }) : null;
      const took = k.cond ? 0 : sv && sv.passed ? Math.floor(dmg / 2) : dmg;
      if (took) this._applyDamage(atk, [Object.assign({ amt: took, type: k.type }, k.ignoreRes ? { ignoreRes: true } : {})], true, false);
      const svTxt = sv ? `${String(k.ab).toUpperCase()} ${sv.auto ? sv.detail : sv.total + ' vs DC ' + dc} — ` : '';
      let what;
      if (k.cond){
        const got = sv.passed ? '' : C._inflictCond(this._order().find(x => x.id === atk.id) || atk, { cond: k.cond, dur: { kind: 'end-next', src: true } }, dc, k.ab, who);
        what = sv.passed ? 'saves' : got === 'immune' ? 'immune to ' + k.cond.toLowerCase() : got === 'had' ? 'already ' + k.cond.toLowerCase() : '<strong>' + esc(k.cond.toLowerCase()) + '</strong> until the end of ' + esc(who.name) + '’s next turn';
      } else what = `${sv && sv.passed ? 'saves, ' : ''}<strong>${took} ${esc(k.type)}</strong> <span class="dim">(${k.flat ? det.join('') + (k.ignoreRes ? ', ignores resistance' : '') : n + 'd' + k.die + ': ' + det.join('+')}${sv && sv.passed ? ', halved' : ''})</span>`;
      const txt = `<strong>${esc(who.name)}</strong> — ${esc(r.name)}: <strong>${esc(atk.name)}</strong> ${svTxt}${what}`;
      this._setResultAppend(' ' + txt); this._log.unshift(txt);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    if (r.when === 'damage' && r.takeInstead){
      // "This damage to you can't be reduced or prevented in any way": taken
      // whole, untyped. What else the hit does stays with the target.
      const amt = o.dmg || 0;
      if (amt > 0) this._applyDamage(who, [{ amt, type: null }], false, false);
      this._scaleParts(o, () => 0);
      this._commit(o, `${by} — ${who.name} takes the ${amt} instead`);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    if (r.when === 'damage' && r.invisible){
      this._commit(o, `${by} — invisible until the ${r.invisible} of ${who.name}’s next turn`);
      const C = panelDefs.combat, i = state.combatants.findIndex(x => x.id === who.id);
      if (C && i >= 0 && (state.combatants[i].hp || 0) > 0) C._setCondTimer(i, 'Invisible', { kind: r.invisible + '-next' });
      save(); C?._render?.(); this._render();
      return;
    }
    if (r.when === 'damage'){
      const was = o.dmg;
      if (r.halve) this._scaleParts(o, a => Math.floor(a / 2));
      else if (r.zero) this._scaleParts(o, () => 0);
      else if (r.reduce){
        let n = 0; for (let i = 0; i < r.reduce[0]; i++) n += this._d(r.reduce[1]);
        this._reduceParts(o, n);
      }
      let tail = '';
      if (r.ownDice && r.dice){
        const n = this._roll(r.dice);
        this._reduceParts(o, n.total); tail = ` (${r.dice}: ${n.detail})`;
        if (r.atZero && o.dmg === 0) tail += ' — down to 0: ' + r.atZero;
      }
      if (r.parry){
        const hp = this._partyOf(who), pool = this._pool(who, 'Superiority Dice');
        const md = k => Math.floor((((hp || {}).abilities || {})[k] || 10) / 2) - 5;
        const mod = this._edOf(who) === '2014' ? md('dex') : Math.max(md('str'), md('dex'));
        const die = parseInt(String((pool && pool.die) || 'd8').replace(/^\d*d/, ''), 10) || 8, d = this._d(die);
        this._reduceParts(o, d + mod); tail = ` (d${die} ${d} ${mod >= 0 ? '+' : '−'} ${Math.abs(mod)})`;
      }
      if (r.cut){
        const hp = this._partyOf(who) || {}, k = r.cut, pb = +((hp.sheet || {}).profBonus) || this._pb(hp.level);
        let n = 0, det = [];
        if (k.slotX){ const L = +((/\bL(\d)/.exec(spent || '') || [])[1]) || 0; n = k.slotX * L; det.push(k.slotX + ' × L' + L); }
        else {
          let die = k.die;
          if (k.pool){ const pool = this._pool(who, k.pool); die = parseInt(String((pool && pool.die) || 'd6').replace(/^\d*d/, ''), 10) || 6; }
          const cnt = k.nPb ? pb : (k.n || 1);
          for (let i = 0; i < cnt; i++){ const d = this._d(die); n += d; det.push('d' + die + ' ' + d); }
          if (k.pb){ n += pb; det.push(pb + ' PB'); }
          if (k.ab){ const m = Math.floor((((hp.abilities || {})[k.ab]) || 10) / 2) - 5; n += m; det.push(m + ' ' + k.ab.toUpperCase()); }
          if (k.min) n = Math.max(k.min, n);
        }
        this._reduceParts(o, Math.max(0, n)); tail = ` (−${Math.max(0, n)}: ${det.join(' + ')})`;
      }
      if (r.deflect){
        const n = this._deflectRoll(who);
        this._reduceParts(o, n.total);
        tail = ` (${n.detail})` + (o.dmg === 0 ? ' — down to 0: ' + (this._edOf(who) === '2014' ? 'it can be caught and thrown back (1 ki point)' : 'a Focus Point redirects it') : '');
      }
      this._commit(o, `${by}, ${was} → ${o.dmg}${tail}`);
      return;
    }
    if (r.when === 'tohit'){
      // A to-hit reaction can turn a hit into a miss, so the roll is always
      // re-tested against AC rather than assumed still to land.
      let desc;
      // The attack made to miss: outright (Illusory Self), or on a die
      // (Armor of Hexes' d6, 4 or higher).
      if (r.autoMiss || r.missDie){
        const n = r.missDie ? this._d(r.missDie) : 0, miss = r.autoMiss || n >= r.missOn;
        if (miss){ o.hit = false; o.crit = false; }
        this._commit(o, `${by}${r.missDie ? ', d' + r.missDie + ' ' + n : ''} — ${miss ? 'it misses' : 'it still hits'}`);
        return;
      }
      if (r.acDie){
        const n = this._d(r.acDie), hp = this._partyOf(who);
        o.acBonus = (o.acBonus || 0) + n; desc = `${by}, AC +${n} (d${r.acDie})`;
        if (hp && r.from === 'bardic'){ hp.bardicInspiration = false; hp.bardicFrom = null; }
      } else if (r.ac != null){
        o.acBonus = (o.acBonus || 0) + r.ac; desc = `${by}, AC +${r.ac}`;
      } else if (r.disadv || r.reroll){
        // Nothing to reroll on a hand-entered total — the DM typed a number,
        // not a d20. Spend it and let them re-roll at the table.
        if (o.nat == null){ this._commit(o, `${by} — reroll it yourself`); return; }
        const n2 = this._d(20);
        const keep = r.disadv ? Math.min(o.nat, n2) : n2;
        desc = `${by}, ${o.nat}${r.disadv ? ' / ' : ' → '}${n2}${r.disadv ? ' → ' + keep : ''}`;
        o.nat = keep;
        o.total = keep + (o.bonus || 0);
        o.crit = keep === 20;
      } else {
        // Cutting Words rolls the bard's own die: a d6 to 4th level, d8, d10, d12.
        const bd = r.name === 'Cutting Words' && typeof sktBardicDie === 'function' && this._partyOf(who) ? parseInt(String(sktBardicDie(this._partyOf(who))).slice(1), 10) : 0;
        const sub = r.pb ? this._pb(r._lvl || (this._partyOf(who) || {}).level) : this._d(bd || r.die);
        o.total -= sub; desc = `${by}, −${sub}`;
      }
      const ac = (sktAcOf(o.target) || 0) + (o.acBonus || 0);
      // A natural 1 misses whatever the total says — which a reroll can now
      // produce, so the rule has to be applied here and not only at roll time.
      o.hit = o.crit || (o.nat !== 1 && o.total >= ac);
      this._commit(o, desc);
      if (r.ac != null && r.shield && who.id === o.target.id){ this._keepShield(who, r.ac); save(); panelDefs.combat?._render?.(); this._render(); }
      return;
    }
    this._commit(o, by);   // no mechanics: spent, logged, the DM adjudicates
  },

  // Shield lasts "until the start of your next turn": every attack until
  // then meets the +5, not only the one it answered. A dragon's second claw
  // hit the wizard's old AC. A built character's is the sheet's switch (its
  // AC worked out again, the sheet showing it); anyone else's goes on the
  // combatant. The tracker takes both off as that creature's turn starts.
  _keepShield(who, n){
    const p = this._partyOf(who);
    if (p && p.build && (((p.sheet || {}).states) || []).some(s => s && s.key === 'Shield')){
      p.active = Object.assign({}, p.active, { Shield: true });
      return;
    }
    if (who.shieldAc) return;
    who.shieldAc = n; who.ac = (+who.ac || 0) + n;
  },

  // Brutal Strike can be chosen: a 2024 barbarian attacking recklessly, on
  // their own turn, not used yet this turn. Its extra damage, or null.
  _brutalOk(c){
    const p = c && c.isPC && c.id === state.activeCombatantId ? this._partyOf(c) : null;
    if (!p || !(p.active || {})['Reckless Attack'] || c.brutalTurn === this._turnKey() || this._wsOf(c)) return null;
    return (((p.sheet || {}).extraDamage) || []).find(x => x && x.label === 'Brutal Strike') || null;
  },

  // `opts` lets an opportunity attack say who is swinging and at whom without
  // borrowing state.activeCombatantId to say it. Borrowing was a real bug:
  // _applyHpDelta calls save(), so the wrong creature's id reached
  // localStorage — the turn looked right on this screen and had moved to the
  // reactor everywhere the state syncs to.
  // A monster's other damage (sktParseMonsterAttacks' alt, altWhen): is it
  // the one now? Its own hit points at half or fewer (a swarm) or Bloodied
  // (a quaggoth); the target's (a blood hawk's beak); at range, when the
  // tokens say so; otherwise the DM's chip on the row (two hands, enlarged,
  // shillelagh), kept on the creature.
  _altActive(c, t, a){
    const w = a && !a.pc && a.alt && a.altWhen; if (!w || !c) return false;
    const half = x => !!x && (x.hpMax || 0) > 0 && (x.hp || 0) > 0 && (x.hp || 0) <= x.hpMax / 2;
    if (w.kind === 'self') return half(c);
    if (w.kind === 'target') return half(t);
    if (w.kind === 'range' && t){ const ft = this._ftBetween(c, t); if (ft != null) return ft > (a.reach || 5); }
    return !!(c.altOn && c.altOn[a.name]);
  },
  // The damage it deals now: the other damage in place of the part of the
  // same type (the rest kept — Zariel's fire with either grip).
  _partsNow(c, t, a){
    // (an extra that comes only sometimes, left off when it doesn't: _plusOn)
    const base = ((a && a.parts) || []).filter(p => !p.when || this._plusOn(c, t, a, p));
    if (!this._altActive(c, t, a)) return base;
    const out = base.map(p => Object.assign({}, p)), used = new Set();
    // (a type it already has, used: a third way of the same weapon — a staff's
    // shillelagh after its two hands — not added on top)
    a.alt.forEach(q => { const j = out.findIndex((p, k) => !used.has(k) && !p.ifAdv && p.type === q.type); if (j >= 0){ out[j] = Object.assign({}, q); used.add(j); } else if (!out.some(p => p.type === q.type)) out.push(Object.assign({}, q)); });
    return out;
  },
  // An extra damage that comes only sometimes (_sktPlusWhen): its own hit
  // points over half (a champion's greatsword) or Bloodied (an Emerald Claw
  // commander's flail); the target's — Bloodied, hurt at all, prone,
  // frightened; otherwise the DM's chip (Menacing Blows, a target Large or
  // bigger), kept on the creature.
  _plusKey(a, p){ return a.name + '|' + p.dice + ' ' + p.type; },
  _plusOn(c, t, a, p){
    const w = p && p.when; if (!w) return true; if (!c) return false;
    const half = x => !!x && (x.hpMax || 0) > 0 && (x.hp || 0) > 0 && (x.hp || 0) <= x.hpMax / 2;
    switch (w.kind){
      case 'selfAbove': return (c.hpMax || 0) > 0 && (c.hp || 0) > c.hpMax / 2;
      case 'selfHalf':  return half(c);
      case 'tgtHalf':   return half(t);
      case 'tgtHurt':   return !!t && (t.hpMax || 0) > 0 && (t.hp || 0) < t.hpMax;
      case 'tgtCond':   return !!t && this._hasCond(t, w.cond);
    }
    return !!(c.plusOn && c.plusOn[this._plusKey(a, p)]);
  },
  _plusChips(c, t, a, i){
    if (!a || a.pc) return '';
    return (a.parts || []).map(p => {
      const w = p.when; if (!w) return '';
      const on = this._plusOn(c, t, a, p), dmg = '+' + p.dice + ' ' + p.type;
      const short = { selfAbove: 'over half HP', selfHalf: 'bloodied', tgtHalf: 'target bloodied', tgtHurt: 'target hurt', tgtCond: 'target ' + w.cond }[w.kind]
        || w.label.replace(/^(?:if|when|while) /i, '').replace(/^(?:the|a|an) [a-z' -]+? (is|has|uses) /i, '').slice(0, 26);
      const title = (p.avg ? p.avg + ' (' + p.dice + ')' : p.dice) + ' ' + p.type + ' damage ' + w.label + (w.kind === 'other' ? (on ? ' — click to leave it off' : ' — click to add it') : (on ? ' — added' : ' — not now'));
      return w.kind !== 'other'
        ? ` <span class="tv-save tv-alt ${on ? 'on' : ''}" title="${esc(title)}">${on ? '✓ ' : ''}${esc(dmg)} · ${esc(short)}</span>`
        : ` <button class="tv-save tv-alt ${on ? 'on' : ''}" data-tv="plustog" data-ai="${i}" data-pk="${esc(this._plusKey(a, p))}" aria-pressed="${on}" title="${esc(title)}">${on ? '✓ ' : ''}${esc(dmg)} · ${esc(short)}</button>`;
    }).join('');
  },
  // Its chip on the row: what the other damage is and when; a button where
  // the DM decides (two hands), a note where the app does (half its hit points).
  _altChip(c, t, a, i){
    const w = a && !a.pc && a.alt && a.altWhen; if (!w) return '';
    const on = this._altActive(c, t, a);
    const dmg = a.alt.map(p => (p.avg && String(p.avg) !== String(p.dice) ? p.avg + ' (' + p.dice + ')' : p.dice) + ' ' + p.type).join(' + ');
    const short = w.kind === 'self' ? (/half/i.test(w.label) ? 'at half HP' : 'bloodied') : w.kind === 'target' ? 'target bloodied' : w.kind === 'range' ? 'at range' : w.kind === 'hands' ? 'two hands'
      : w.label.replace(/^(?:if|when|while|with|in) /i, '').replace(/^(?:the|a|an) [a-z' -]+? (is|has|uses) /i, '').slice(0, 28);
    const auto = w.kind === 'self' || w.kind === 'target' || (w.kind === 'range' && t && this._ftBetween(c, t) != null);
    const title = (on ? 'Dealing ' : 'Deals ') + dmg + ' ' + w.label + (auto ? '' : on ? ' — click for the other damage' : ' — click to use it');
    return auto ? ` <span class="tv-save tv-alt ${on ? 'on' : ''}" title="${esc(title)}">${on ? '✓ ' : 'or '}${esc(short)}</span>`
      : ` <button class="tv-save tv-alt ${on ? 'on' : ''}" data-tv="alttog" data-ai="${i}" aria-pressed="${on}" title="${esc(title)}">${on ? '✓ ' : ''}${esc(short)}</button>`;
  },
  _rollAttack(ai, opts){
    const o = opts || {};
    const c = o.attacker || this._active();
    const t = o.target || this._order().find(x => x.id === this._armed);
    if (!t){ this._setResult('<span class="dim">Pick a target on the right first.</span>'); this._render(); return; }
    const a = this._attacksFor(c)[ai]; if (!a) return;
    if (this._charmBlocks(c, t)) return;
    // Eldritch Blast's beams: one Action, a separate attack roll for each,
    // a target for each — the first at the creature picked, the rest as a
    // Multiattack's are.
    if (a.beams > 1 && !o.queued && !o.cleave && !this._queue){
      const items = []; for (let k = 0; k < a.beams; k++) items.push({ ai, name: a.name + ' (beam ' + (k + 1) + ')' });
      this._queue = { srcId: c.id, name: c.name, items, i: 0, hits: 0, misses: 0, pc: true, label: a.name };
      return this._rollAttack(ai, Object.assign({}, o, { attacker: c, target: t, queued: true }));
    }
    this._snapshot(`${c.name} · ${a.name} → ${t.name}`);
    // Advantage and disadvantage, the most-used modifier in the game and the
    // one thing the panel had no way to express. Both dice are shown, because
    // a DM reading "18" wants to know it was 18 and 4.
    // 5e: ANY source of advantage and ANY source of disadvantage cancel to a
    // straight roll — they don't stack or net out. So the toggle and a dodging
    // target are collected as two booleans, not summed.
    const asked = o.mode != null ? o.mode : this._adv;
    const cm = this._condMods(c, t);
    // Every source collected, then reduced once. 5e does not stack or net
    // them out: any advantage and any disadvantage together is a straight
    // roll, however many of each there are.
    const advWhy = cm.adv.slice(), disWhy = cm.dis.slice();
    if (asked > 0) advWhy.unshift('called');
    if (asked < 0) disWhy.unshift('called');
    // Dodge: "if you can see the attacker", and lost "if you are
    // incapacitated or if your speed drops to 0" (grappled, restrained).
    if (t.dodging && !this._incap(t) && !this._hasCond(t, 'grappled') && !this._hasCond(t, 'restrained') && !this._hasCond(t, 'blinded')
        && !(this._invisNow(c) && !this._seesUnseen(t, c))) disWhy.push('target dodging');
    // An ally's Help against this target: used by this roll.
    const helper = this._order().find(o => o !== c && o.helping && o.helping.target === t.id && this._sideOf(o) === this._sideOf(c));
    if (helper){ advWhy.push('helped by ' + helper.name); helper.helping = null; }
    // Weapon mastery left from an earlier hit: Vex (this attacker's next
    // attack on that creature has advantage), Sap (this attacker's next attack
    // has disadvantage). Each is used by the attack that reads it.
    if (c.vex && c.vex.tgt === t.id){ advWhy.push('Vex'); c.vex = undefined; }
    // Vow of Enmity: advantage on attacks against the vowed creature, for a
    // minute.
    // Precise Hunter (a 2024 ranger's 17th level): advantage on attacks
    // against the creature its Hunter's Mark is on, while it concentrates.
    const hmk = (c.marks || {}).hm;
    if (hmk && hmk.tgt === t.id && c.isPC){
      const hp0 = this._partyOf(c);
      if (hp0 && /Hunter.s Mark/i.test(String(hp0.concentration || '')) && (((hp0.sheet || {}).featureList) || []).some(f => f && f.name === 'Precise Hunter' && !f.info)) advWhy.push('Precise Hunter');
    }
    const vow = (c.marks || {}).vow;
    if (vow && vow.tgt === t.id && (state.combatRound || 1) - (vow.round || 1) < 10) advWhy.push('Vow of Enmity');
    // Distracting Strike: the next attack on it by someone other than the fighter.
    if (t.distracted && (t.distracted.any || t.distracted.by !== c.id)){ advWhy.push(t.distracted.any || 'distracted by ' + t.distracted.name); t.distracted = undefined; }
    // Steady Aim: the next attack this turn.
    if (c.aimed && !c.aimed.used && typeof sktMoveKey === 'function' && c.aimed.k === sktMoveKey()){ advWhy.push(c.aimed.label || 'Steady Aim'); c.aimed = Object.assign({}, c.aimed, { used: true }); }
    // Fighting Spirit: "advantage on weapon attack rolls until the end of the current turn".
    if (c.fspirit && c.fspirit === this._turnKey() && a.pc && !a.spell && !a.save) advWhy.push('Fighting Spirit');
    if (c.zealous) advWhy.push('Zealous Presence');
    if (c.warCry) advWhy.push(c.warCry.name + '’s War Cry');
    if (c.advNext){ if (c.advNext.turn === this._turnKey()) advWhy.push((c.advNext.name || 'its last') + ' hit'); c.advNext = undefined; }
    if (!c.isPC && c.reckless && c.reckless.turn === this._turnKey() && !a.ranged && !a.spell && !a.save) advWhy.push('reckless');
    // Ancestral Protectors: the creature the raging guardian marked has
    // disadvantage on attacks against anyone else.
    const anc = this._ancestralOn(c);
    if (anc && t.id !== anc.id) disWhy.push('Ancestral Protectors (' + anc.name + ')');
    // Assassinate: advantage on a creature that hasn't taken a turn yet.
    if (a.pc && c.isPC && this._notYetActed(t) && (((this._partyOf(c) || {}).sheet || {}).featureList || []).some(f => f && f.name === 'Assassinate' && !f.info)) advWhy.push('Assassinate: ' + t.name + ' hasn’t acted');
    if (c.sapped){ disWhy.push('sapped'); c.sapped = undefined; }
    { const dt = sktTagsOf(c.conditions).dis; if (dt){ const tm = (c.condTimers || {})[dt]; disWhy.push(tm && tm.byName ? tm.byName + '’s doing' : 'disadvantage on attacks'); } }
    { const av = ((state.combatants || []).find(x => x.id === c.id) || c).averse; if (av && !c.isPC) disWhy.push(av.name); }
    if (c.mocked){ disWhy.push(c.mocked.name + '’s ' + (c.mocked.spell || 'mockery')); c.mocked = undefined; }
    // Long range: disadvantage. Past its reach or range: rolled anyway (the
    // tokens may be loosely placed), and said.
    const rc = this._rangeCheck(c, t, a);
    if (rc && rc.dis && !a.sharp) disWhy.push(rc.dis);
    // (thrown or shot, not swung: the 5 ft rule is for a ranged attack)
    if ((a.ranged || (rc && rc.dis) || this._thrownAt(c, t, a)) && !a.closeOk){ const foe = this._rangedThreat(c); if (foe) disWhy.push('ranged, ' + foe.name + ' within 5 ft'); }
    // Blood Frenzy (a sahuagin, a quipper): "advantage on melee attack rolls
    // against any creature that doesn't have all its hit points".
    const CB = panelDefs.combat;
    if (!a.pc && !a.ranged && !a.spell && CB && typeof CB._hasTrait === 'function' && CB._hasTrait(c, /^Blood Frenzy\b/i)
        && (t.hp || 0) < (t.hpMax || 0)) advWhy.push('blood frenzy — ' + t.name + ' is hurt');
    // Bloodied Frenzy (a 2024 berserker, a quaggoth, a boar): "While
    // Bloodied, the berserker has Advantage on attack rolls".
    { const bf = !a.pc && CB && typeof CB._bloodiedAdv === 'function' ? CB._bloodiedAdv(c) : null; if (bf && bf.atk) advWhy.push(bf.name.toLowerCase() + ' — bloodied'); }
    // Sunlight Sensitivity, while the scene is in sunlight (the switch by Adv).
    if (state.combatSunlight && this._sunSensitive(c)) disWhy.push('sunlight sensitivity');
    else if (this._lightSensitive(c) && this._inBrightLight(c)) disWhy.push('light sensitivity');
    // A character's exhaustion: 2024, −2 a level on the roll; 2014, from the
    // third level, disadvantage. (Its conditions are already counted above.)
    let exhBonus = 0;
    if (c.isPC && typeof csRollEffects === 'function'){
      const pp = this._partyOf(c);
      if (pp && +pp.exhaustion > 0){
        const fx = csRollEffects(pp, 'attack');
        exhBonus = fx.bonus || 0;
        if ((fx.dis || []).includes('exhaustion')) disWhy.push('exhaustion');
      }
    } else if (!c.isPC && typeof sktMonsterExh === 'function'){
      const ex = sktMonsterExh(c, 'attack'); exhBonus = ex.bonus; if (ex.dis) disWhy.push('exhaustion');
    }
    const pcSheet = a.pc ? ((this._partyOf(c) || {}).sheet || {}) : {};
    const atkTags = ['attack', a.spell ? 'attack:spell' : a.str ? 'attack:str' : ''];
    (pcSheet.rollAdv || []).forEach(x => { if ((x.on || []).some(k => atkTags.includes(k))) advWhy.push(x.label); });
    // Brutal Strike (2024): with Reckless Attack, one Strength attack a turn
    // gives up its advantage — all of it — for the extra die and a blow if it
    // hits. "The chosen attack roll mustn't have Disadvantage."
    let brutal = false, brutalNote = '';
    if (this._brutal === this._turnKey() + '|' + c.id && a.pc && a.str && !a.spell){
      if (disWhy.length) brutalNote = 'Brutal Strike: not with disadvantage';
      else { advWhy.length = 0; brutal = true; this._brutal = null; c.brutalTurn = this._turnKey(); brutalNote = 'Brutal Strike: its advantage given up'; }
    }
    const adv = advWhy.length > 0, dis = disWhy.length > 0;
    const mode = (adv && dis) ? 0 : adv ? 1 : dis ? -1 : 0;
    // Cover: total, and there is no attack to roll; half or three-quarters
    // raise the AC it has to beat.
    const cov = this._coverFor(c, t, a);
    if (cov.total){
      this._setResult(`<strong>${esc(t.name)}</strong> has total cover from <strong>${esc(c.name)}</strong> — it can&rsquo;t be targeted directly. <span class="dim">(Change it under the targets.)</span>`, true);
      this._render(); return;
    }
    const luck = [];
    let nat = sktD20Lucky(c, n => this._d(n), luck);
    // Say which reasons applied, and say when they cancelled — a DM watching
    // a straight roll on a prone, restrained target needs to know the panel
    // saw both and did not simply miss them.
    const whyTxt = (list) => list.join(', ');
    let hitNote = '';
    if (adv && dis){
      hitNote = 'straight — ' + whyTxt(advWhy) + ' vs ' + whyTxt(disWhy);
    } else if (adv || dis){
      hitNote = whyTxt(adv ? advWhy : disWhy);
    }
    if (mode){
      const n2 = sktD20Lucky(c, n => this._d(n), luck);
      const keep = mode > 0 ? Math.max(nat, n2) : Math.min(nat, n2);
      hitNote = `${nat}/${n2} → ${keep} ${mode > 0 ? 'adv' : 'dis'}`
        + (hitNote ? ` (${hitNote})` : '');
      nat = keep;
    }
    if (luck.length) hitNote = (hitNote ? hitNote + ' · ' : '') + luck.join(', ');
    if (brutalNote) hitNote = (hitNote ? hitNote + ' · ' : '') + brutalNote;
    if (a.recharge) this._markRechargeSpent(c, a.rechargeAs || a.name);
    this._markUsed(c, a);
    // (a harvester devil's Diabolic Ward: suppressed by its own attack roll)
    this._blurBreak(c, 'atk');
    // A multiattack is one action for the whole sequence, not one per swing.
    // Two-weapon fighting: the other light weapon's attack is the Bonus
    // Action — or, with its Nick mastery (2024), part of the Attack action,
    // once a turn. It follows an Attack action with a light weapon.
    if ((a.offhand || a.bonusAction) && !o.queued){
      const nick = a.offhand && /^nick$/i.test(String(a.mastery || '')) && (c.onceTurn || {}).Nick !== this._turnKey();
      const after = c.actionUsed;
      if (nick){ c.onceTurn = Object.assign({}, c.onceTurn, { Nick: this._turnKey() }); this._spend(c, 'actionUsed'); }
      else this._spend(c, 'bonusUsed');
      hitNote = (hitNote ? hitNote + ' · ' : '') + (nick ? 'Nick: part of the Attack action' : a.offhand ? 'off-hand: its Bonus Action' : 'its Bonus Action')
        + (after || a.feature || a.spell ? '' : a.offhand ? ' (after the Attack action with a light weapon)' : ' (after an attack with the first)');
    }
    // (a reaction's attack — an opportunity attack, Sentinel's — spends the
    // reaction, already, and not the creature's Action)
    else if (!o.reaction && (!o.queued || (this._queue && this._queue.i === 0 && !this._queue.legendary && !this._queue.bonus))) this._spend(c, this._econFor(a));
    const bonus = a.pc ? a.bonus : (parseInt(String(a.toHit || '').replace(/[^\d+-]/g, ''), 10) || 0);
    // Dice a state adds to the roll (Bless's d4).
    const extra = (pcSheet.rollDice || []).filter(x => (x.on || []).some(k => atkTags.includes(k))).map(x => ({ label: x.label, n: this._d(x.die) }));
    if (sktRuleOn('condRolls') && this._hasCond(c, 'baned')) extra.push({ label: 'Bane', n: -this._d(4) });
    // Blade Ward (2024), on the target: "the attacker subtracts 1d4".
    const wardP = t.isPC ? this._partyOf(t) || t : t;
    if (wardP.concentration === 'Blade Ward' && this._edOf(t) !== '2014') extra.push({ label: 'Blade Ward', n: -this._d(4) });
    if (extra.length) hitNote = (hitNote ? hitNote + ' · ' : '') + extra.map(x => x.label + (x.n < 0 ? ' −' + -x.n : ' +' + x.n)).join(', ');
    if (exhBonus) hitNote = (hitNote ? hitNote + ' · ' : '') + 'exhaustion ' + exhBonus;
    if (rc && rc.out) hitNote = (hitNote ? hitNote + ' · ' : '') + '⚠ ' + rc.out;
    // Attacking gives a hidden creature away, hit or miss.
    if (c.hidden){ c.hidden = null; hitNote = (hitNote ? hitNote + ' · ' : '') + 'no longer hidden'; }
    if (panelDefs.combat) panelDefs.combat._breakSanct(c, 'attacked');
    if (panelDefs.combat && panelDefs.combat._breakInvis(c, 'attacked')) hitNote = (hitNote ? hitNote + ' · ' : '') + 'no longer Invisible';
    const total = nat + bonus + exhBonus + extra.reduce((s, x) => s + x.n, 0);
    // "Any attack that hits a paralysed or unconscious creature is a
    // critical hit if the attacker is within 5 feet of it." It has to be a
    // hit first, so this is applied after the comparison and not before.
    // A marut's Unerring Slam: "automatic hit", no roll to compare.
    const autoHit = !a.pc && a.toHit === 'auto';
    if (autoHit) hitNote = 'automatic hit';
    // A Champion's Improved Critical: a weapon crits on 19 (Superior, 18).
    // (and a Hexblade's Curse: a critical on 19 or 20 against the cursed
    // creature, any attack roll. The sheet, which can't know the target,
    // puts the 19 and the bonus damage on every attack while the curse is
    // on: against another creature they're taken back off here.)
    const hexc = this._hexCursed(c, t), hexOff = this._hexElsewhere(c, t);
    const critAt = Math.min(hexc ? 19 : 20, a.pc && !a.spell && !hexOff ? Math.min(20, +(((this._partyOf(c) || {}).sheet || {}).critRange) || 20) : 20);
    const natCrit = !autoHit && nat >= critAt;
    let hit = autoHit || natCrit || (nat !== 1 && total >= (sktAcOf(t) || 10) + cov.ac);
    const img = autoHit ? null : this._mirrored(c, t, hit, total, natCrit);
    if (img){ hitNote = (hitNote ? hitNote + ' · ' : '') + img.note; if (img.took) hit = false; }
    if (this._coverNote(cov)) hitNote = (hitNote ? hitNote + ' · ' : '') + this._coverNote(cov);
    const crit = hit && (natCrit || (!autoHit && cm.autoCrit));
    // What a hit does when it deals no damage (a roper's tendril grapples).
    if (hit && !a.pc && !(a.parts || []).length && a.effect) hitNote = (hitNote ? hitNote + ' · ' : '') + a.effect;
    if (crit && !natCrit){
      hitNote = (hitNote ? hitNote + ' · ' : '') + 'automatic crit within 5 ft';
    }
    // Remarkable Athlete (a 2024 Champion): "Immediately after you score a
    // Critical Hit, you can move up to half your Speed without provoking
    // Opportunity Attacks." Half its Speed more on the move budget, and that
    // far draws none (each critical, another half). It was a note.
    if (crit && c.isPC && typeof sktMoveKey === 'function' && sktMoveKey()
        && (((this._partyOf(c) || {}).sheet || {}).featureList || []).some(f => f && f.name === 'Remarkable Athlete' && !f.info)){
      const live = (state.combatants || []).find(x => x.id === c.id) || c, tok = this._tokenFor(c), B = this._bm();
      const own = c.id === state.activeCombatantId, mi = own ? this._moveNow(c) : null;
      const sp = mi && mi.speed != null ? mi.speed : tok && B && typeof B._tokenSpeed === 'function' ? B._tokenSpeed(tok) : null;
      if (sp != null){
        const half = Math.floor(sp / 2), fm = live.freeMove && live.freeMove.k === sktMoveKey() ? live.freeMove : null;
        live.freeMove = fm ? Object.assign({}, fm, { ft: fm.ft == null ? null : fm.ft + half })
          : { k: sktMoveKey(), ft: half, src: 'Remarkable Athlete', x: tok ? tok.x : null, y: tok ? tok.y : null, elev: tok ? (+tok.elev || 0) : 0, from: mi ? mi.moved : null };
        c.freeMove = live.freeMove;
        hitNote = (hitNote ? hitNote + ' · ' : '') + 'Remarkable Athlete: it can move up to ' + half + ' ft without provoking opportunity attacks';
      }
    }
    // Damage is carried as PARTS all the way to the tracker, never flattened.
    let parts = [], detail = '', wDice = null, wSum = null;
    const dbl = d => String(d).replace(/^(\d*)d/, (s, n) => (2 * (parseInt(n || '1'))) + 'd');
    if (a.pc){
      // "1d8+3 slashing" off the imported sheet.
      // Any sum of dice and numbers — "2d6+1d4+3", and a flat "1" (an Unarmed
      // Strike's 1 + Strength), which came out as 0 when only dice were read.
      const m = String(a.dmgText).match(/^\s*((?:\d*d\d+|\d+)(?:\s*[+-]\s*(?:\d*d\d+|\d+))*)\s*(.*)$/i);
      // Cleave's second swing: the weapon's damage without the ability modifier.
      // (a die of its own: Polearm Master's butt end, a d4 in place of the weapon's)
      const dice0 = o.cleave ? String(m ? m[1] : a.dmgText).replace(/\+\s*\d+(?!\s*\d*d)/g, '') : (m ? m[1] : a.dmgText);
      const dice = o.die ? String(dice0).replace(/^\s*\d*d\d+/, o.die) : dice0;
      const type = o.dtype || (m && m[2] ? m[2] : '').trim().replace(/^damage\s*/i, ''), pp = this._partyOf(c);
      // The sheet's own roller and options, so a hit here lands what the sheet
      // would roll: Rage Damage, Great Weapon Fighting, a crit's extra dice.
      if (pp && typeof sktDamageRoll === 'function' && typeof csDamageOpts === 'function' && /\d/.test(dice)){
        const r = sktDamageRoll(dice, crit, csDamageOpts(pp, a, false));
        parts = [{ amt: r.total, type }]; detail = r.detail;
        if (!a.spell && /\d*d\d+/.test(dice)){ wDice = dice; wSum = r.dice; }
      } else {
        const r = this._roll(crit ? dbl(dice) : dice);
        parts = [{ amt: r.total, type }];
        detail = r.detail;
        const rb = typeof sktRageBonus === 'function' ? sktRageBonus(pp, a) : 0;
        if (rb){ parts[0].amt += rb; detail += ' + ' + rb + ' rage'; }
      }
      // Radiant Strikes (a 2024 paladin from 11th level): every melee weapon
      // or Unarmed Strike hit deals an extra 1d8 radiant — Improved Divine
      // Smite (2014), a melee weapon's. The sheet only said so.
      const rsF = pp && !a.spell && !a.save && !a.ranged && (((pp.sheet || {}).featureList) || []).find(f => f && !f.info
        && (f.name === 'Radiant Strikes' || (f.name === 'Improved Divine Smite' && !/^Unarmed Strike/i.test(a.name))));
      // Elemental Cleaver, its type picked: a weapon's damage is that type, and
      // 1d6 more of it.
      const clv = pp && pp.rage && !a.spell && !/^Unarmed Strike/i.test(a.name) && (pp.active || {})['Elemental Cleaver'];
      if (clv && parts.length){
        parts[0].type = clv;
        const r3 = typeof sktDamageRoll === 'function' ? sktDamageRoll('1d6', crit) : this._roll(crit ? '2d6' : '1d6');
        parts.push({ amt: r3.total, type: clv }); detail += ' + Elemental Cleaver ' + r3.detail + ' ' + clv;
      }
      // Empowered Strikes (a 2024 monk from 6th level): an Unarmed Strike
      // "can deal your choice of Force damage or its normal damage type" —
      // force, where the target takes more of it (an air or fire elemental,
      // a ghost: resistant to bludgeoning, not to force). It was a note.
      const emp = pp && !a.spell && /^Unarmed Strike/i.test(a.name) && this._edOf(c) !== '2014'
        && (((pp.sheet || {}).featureList) || []).some(f => f && f.name === 'Empowered Strikes' && !f.info);
      if (emp && parts.length && parts[0].type && !/^force$/i.test(parts[0].type) && this._typeRank(t, 'force') > this._typeRank(t, parts[0].type)){
        detail += ' (Empowered Strikes: force, not ' + String(parts[0].type).toLowerCase() + ')'; parts[0].type = 'force';
      }
      // Hexblade's Curse: the proficiency bonus is in the sheet's damage while
      // the curse is on — right against the cursed creature, taken off
      // against any other.
      if (hexOff && parts.length){ const pb = +((pp && pp.sheet) || {}).profBonus || 2; parts[0].amt = Math.max(0, parts[0].amt - pb); detail += ' − ' + pb + ' (Hexblade’s Curse is on ' + hexOff + ')'; }
      // 2014 Rage: "a melee weapon attack using Strength" — a melee weapon
      // thrown past its reach is a ranged attack, so no Rage Damage, unless
      // the Path of the Giant's Crushing Throw (Giant's Havoc) adds it. The
      // sheet's melee row carries it, and a thrown handaxe hit for it too.
      if (pp && pp.rage && a.pc && !a.spell && !a.save && a.str && parts.length && this._edOf(c) === '2014' && this._thrownAt(c, t, a)
          && !(((pp.sheet || {}).featureList) || []).some(f => f && /^Giant.s Havoc$/.test(f.name) && !f.info)){
        const bl = ((((pp.sheet || {}).classLevels) || []).find(x => x && x.cls === 'barbarian') || {}).level || (/barbarian/i.test(String(pp.cls || '')) ? +pp.level || 1 : 0);
        const rd = bl ? (bl >= 16 ? 4 : bl >= 9 ? 3 : 2) : 0;
        if (rd){ parts[0].amt = Math.max(0, parts[0].amt - rd); detail += ' − ' + rd + ' rage (thrown: a ranged attack)'; }
      }
      // Thrown Weapon Fighting: +2 damage on a ranged attack with a thrown
      // weapon — a melee weapon thrown past its reach, or a dart. The sheet
      // only said so.
      const twf = pp && a.pc && !a.spell && !a.save && (a.props || []).includes('T') && (a.ranged || this._thrownAt(c, t, a))
        && (((pp.sheet || {}).featureList) || []).some(f => f && f.name === 'Thrown Weapon Fighting' && !f.info);
      if (twf && parts.length){ parts[0].amt += 2; detail += ' + 2 (Thrown Weapon Fighting)'; }
      if (rsF && parts.length){
        const r2 = typeof sktDamageRoll === 'function' ? sktDamageRoll('1d8', crit) : this._roll(crit ? '2d8' : '1d8');
        parts.push({ amt: r2.total, type: 'radiant' }); detail += ' + ' + rsF.name + ' ' + r2.detail;
      }
    } else {
      // Damage that comes only with advantage is left off a roll without it.
      // (and its other damage when that's the one: a swarm at half its hit
      // points, two hands on the haft — _partsNow)
      parts = this._partsNow(c, t, a).filter(pt => !pt.ifAdv || mode > 0).map(pt => {
        const r = this._roll(crit ? dbl(pt.dice) : pt.dice);
        detail += (detail ? ' · ' : '') + pt.type + ' ' + r.detail;
        return { amt: r.total, type: pt.type };
      });
    }
    // Martial Advantage (a hobgoblin): an ally beside the target. A monster's
    // Sneak Attack (a spy, an assassin): advantage, or an ally beside the
    // target and no disadvantage. Once per turn — anyone's turn.
    if (hit && !a.pc && !a.spell && !a.save && parts.length && c.extraDmgTurn !== this._turnKey()){
      const ma = this._traitText(c, /^Martial Advantage\b/i), sa = this._traitText(c, /^Sneak Attack\b/i);
      const ally = (ma || sa) ? this._allyBeside(c, t) : null;
      const which = ma && ally ? ['Martial Advantage', ma] : sa && (mode > 0 || (ally && mode >= 0)) ? ['Sneak Attack', sa] : null;
      const dm = which && /\bextra \d+ \((\d+d\d+)\)/i.exec(which[1]);
      if (dm){
        const r = this._roll(crit ? dbl(dm[1]) : dm[1]);
        parts.push({ amt: r.total, type: parts[0].type });
        detail += (detail ? ' · ' : '') + which[0].toLowerCase() + ' ' + r.detail;
        hitNote = (hitNote ? hitNote + ' · ' : '') + which[0].toLowerCase() + ' +' + r.total + (ally && !(which[0] === 'Sneak Attack' && mode > 0) ? ' (' + ally.name + ' beside it)' : '');
        c.extraDmgTurn = this._turnKey();
      }
    }
    // Enlarged: 1d4 more with a weapon or an Unarmed Strike (a character's is
    // offered after the hit, as the sheet's other extra damage is). Reduced:
    // 1d4 less, never below 1.
    const grown = hit && !a.spell && !a.save && parts.length ? sktGrown(c) : 0;
    if (grown > 0 && !a.pc){ const r = this._roll(crit ? '2d4' : '1d4'); parts.push({ amt: r.total, type: parts[0].type }); detail += ' · enlarged ' + r.detail; }
    if (grown < 0){ const r = this._roll('1d4'), all = parts.reduce((n, x) => n + x.amt, 0); let off = Math.min(r.total, Math.max(0, all - 1)); parts = parts.map(x => { const k = Math.min(off, x.amt); off -= k; return Object.assign({}, x, { amt: x.amt - k }); }); detail += ' − ' + r.total + ' (reduced)'; }
    // A charge (a boar's, a centaur's; a 2024 ox's Gore), with Charge pressed
    // this turn: its next hit with that attack adds the extra dice, and the
    // knock-down is asked (below, as it lands).
    let chargeHit = null;
    if (hit && !a.pc && a.charge && c.charged && c.charged.turn === this._turnKey() && parts.length){
      chargeHit = a.charge;
      let r = null;
      if (a.charge.dice){ r = this._roll(crit ? dbl(a.charge.dice) : a.charge.dice); parts.push({ amt: r.total, type: a.charge.type || parts[0].type }); detail += (detail ? ' · ' : '') + 'charge ' + r.detail; }
      hitNote = (hitNote ? hitNote + ' · ' : '') + (a.charge.trait || 'charge').toLowerCase() + (r ? ' +' + r.total : '') + (a.charge.follow ? ' — if prone, ' + a.charge.follow : '');
    }
    // …and anyone else it hits resists the damage.
    if (hit && anc && t.id !== anc.id && parts.length){
      parts = parts.map(x => Object.assign({}, x, { resistOnce: 'Ancestral Protectors' }));
      hitNote = (hitNote ? hitNote + ' · ' : '') + t.name + ' resists it (Ancestral Protectors)';
    }
    // A raging Ancestral Guardian's first hit on its turn marks the target
    // until the start of its next turn.
    if (hit && a.pc && c.isPC && state.activeCombatantId === c.id && (c.onceTurn || {})['Ancestral Protectors'] !== this._turnKey()){
      const gp = this._partyOf(c);
      if (gp && gp.rage && (((gp.sheet || {}).featureList) || []).some(f => f && f.name === 'Ancestral Protectors' && !f.info)){
        c.onceTurn = Object.assign({}, c.onceTurn, { 'Ancestral Protectors': this._turnKey() });
        t.ancestral = { by: c.id, name: c.name };
        hitNote = (hitNote ? hitNote + ' · ' : '') + 'Ancestral Protectors: ' + t.name + ' hindered until ' + c.name + '’s next turn';
      }
    }
    const dmg = parts.reduce((s, x) => s + x.amt, 0);
    this._resolve({ attackerId: c.id, attacker: c.name, label: o.label || a.name, target: t, halt: !!o.halt,
                    total, crit, hit, dmg, parts, queued: !!o.queued, nat, bonus, hitNote, onHit: a.pc ? null : (a.onHit || null), acBonus: cov.ac || 0,
                    type: parts.length ? parts[0].type : '', detail,
                    pcAtk: !!a.pc, critAt, wDice, wSum, mode, brutal, str: !!a.str, hitSlow: !!a.hitSlow, stopRx: a.rider ? '' : a.stopRx || '', hitOutline: !!a.hitOutline, noHeal: a.rider ? null : a.noHeal || null, advHit: a.rider ? '' : a.advHit || '', slowHit: a.pc ? null : (a.slowHit || null), pushHit: a.pc ? null : (a.pushHit || null), venom: !a.pc && !!a.venom && !a.rider, disNext: !a.pc && !!a.disNext, advNext: !a.pc && !!a.advNext, charge: chargeHit,
                    // a druid's beast-form attack: what a Wild Shape form's hit adds (Lunar Form)
                    wsAtk: !a.pc && !!c.isPC && !!this._wsOf(c),
                    // its weapon mastery, and the ability modifier its damage carries (Graze, Topple)
                    image: !!(img && img.took), mastery: a.pc && !a.spell && !(img && img.took) ? String(a.mastery || '') : '',
                    masteryMod: a.pc ? (parseInt(((/[+-]\d+(?!\d*d)/.exec(String(a.dmgText || '').replace(/\s+/g, '')) || ['0'])[0]), 10) || 0) : 0, ranged: !!a.ranged, thrown: this._thrownAt(c, t, a), spellAtk: !!a.spell, props: a.props || null,
                    magical: a.pc || a.magical ? !!a.magical : panelDefs.attacks && this._entryOf(c) && this._entryOf(c)._raw
                             ? panelDefs.attacks._parsed(this._entryOf(c)._raw).magical : false });
  },

  // ─── Multiattack ──────────────────────────────────────────────────────────
  // One swing at a time, each choosing its own target — which is why the queue
  // lives here rather than reusing the Attack Runner's chip bar: the target
  // list is already on screen, so a swing costs one click on the creature you
  // want it to hit. Damage is rolled AT each step, not all up front, so what
  // you see is what the target is about to take.
  // Eye Rays by themselves (a 2014 beholder shoots three, a gazer two): the
  // Multiattack's queue, a random ray each step, never the same one twice.
  _shootRays(ai){
    const c = this._active(), a = c && (this._attacksFor(c) || [])[ai]; if (!a || !a.rays) return;
    if (this._queue) this._finishMulti(true);
    this._queue = { srcId: c.id, name: c.name, items: Array.from({ length: a.shots || 1 }, () => ({ ai, name: a.name, save: true })), i: 0, hits: 0, misses: 0, label: a.name };
    if (this._armed && this._armed !== c.id){ this._rollQueueStep(this._armed); return; }
    this._setResult(`<strong>${esc(c.name)}</strong> — ${esc(a.name)}: pick a target on the right for each`, true); this._render();
  },
  async _startMulti(){
    const c = this._active(); if (!c) return;
    let m = this._multiOf(c); if (!m) return;
    // "As many bite attacks as it has heads": how many now (left blank, the
    // last number given, else what its traits start it at).
    if (m.ask && typeof showConfirm === 'function'){
      const v = await showConfirm('How many ' + m.ask.what + ' does ' + c.name + ' have now?', { title: 'Multiattack', confirmLabel: 'Run',
        input: { label: (m.ask.what.charAt(0).toUpperCase() + m.ask.what.slice(1)) + (m.ask.n ? ' (blank: ' + m.ask.n + ')' : ''), min: 1, max: 30 } });
      if (v === false) return;
      if (typeof v === 'number' && v > 0){ c.multiCount = v; save(); }
      m = this._multiOf(c);
    }
    if (!m || !m.plan.length) return;
    this._queue = { srcId: c.id, name: c.name, items: m.plan, i: 0, hits: 0, misses: 0, pc: !!m.pc };
    // (a duergar despot's: "After one of the attacks, the duergar can move up to its speed without provoking")
    const fm = m.pc ? '' : this._grantFreeMove(c, (this._rawList((this._entryOf(c) || {})._raw, ['actions', 'action']).find(x => /^Multiattack\b/i.test(x.name)) || {}).text, true);
    this._setResult(`<span class="dim">${m.pc ? 'Attack 1 of ' + m.n : 'Multiattack'} — <b>${esc(m.plan[0].name)}</b>: pick a target.${esc(fm)}</span>`);
    this._render();
  },
  _advanceQueue(){
    const q = this._queue; if (!q) return;
    q.i++;
    if (q.i >= q.items.length){ this._finishMulti(false); return; }
    // (a heal on itself — no target to pick: rolled now)
    const src = this._order().find(c => c.id === q.srcId), nx = src && (this._attacksFor(src) || [])[q.items[q.i].ai];
    if (nx && nx.heal && nx.heal.self){ this._rollQueueStep(src.id); return; }
    this._setResultAppend(`<span class="dim"> · next <b>${esc(q.items[q.i].name)}</b></span>`);
    this._render();
  },
  _finishMulti(stopped){
    const q = this._queue; if (!q) return;
    this._log.unshift(`<strong>${esc(q.name)}</strong> ${q.legendary ? esc(q.legendary) + (q.lair ? ' (lair)' : ' (legendary)') : q.label ? esc(q.label) : q.pc ? 'Attack action' : 'Multiattack'} ${stopped ? 'stopped' : 'done'}`
      + ` — ${q.hits} hit${q.hits === 1 ? '' : 's'}` + (q.misses ? `, ${q.misses} missed` : ''));
    this._queue = null;
    this._render();
  },
  _setResultAppend(html){ this._result = (this._result || '') + html; },
  // A queue step: roll the current item at whoever was just clicked.
  _rollQueueStep(targetId){
    const q = this._queue; if (!q) return;
    const src = this._order().find(c => c.id === q.srcId);
    const t = this._order().find(c => c.id === targetId);
    const it = q.items[q.i];
    // The creature can leave the fight mid-sequence — killed by a reaction, or
    // removed by the DM. Abandon rather than throw.
    if (!src || !t || !it){ this._finishMulti(true); return; }
    const a = (this._attacksFor(src) || [])[it.ai];
    // A cantrip in place of one of the Attack action's attacks (_pcAttackOf):
    // one — the swings after it are weapons again.
    if (q.pc && !q.label && a && a.spell){
      const L = this._attacksFor(src) || [];
      q.items.forEach((x, k) => {
        if (k <= q.i || !x.choice) return;
        x.choice = x.choice.filter(ai => !(L[ai] || {}).spell);
        if (!x.choice.includes(x.ai) && x.choice.length) Object.assign(x, { ai: x.choice[0], name: L[x.choice[0]].name, save: false });
      });
    }
    // (a legendary heal — a unicorn's Heal Self: no roll to hit, the heal)
    if (a && a.heal){
      this._snapshot(`${src.name} · ${a.name}`);
      // (after a step's own result — Consume Memories' — the heal is added)
      this._healApply(src, a.heal.self ? src : t, a, this._queue.i > 0);
      this._queue.hits++; save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._advanceQueue();
      return;
    }
    if (a && !a.toHit && (a.save || a.rays)){ this._queueSave(src, t, it.ai); return; }
    this._rollAttack(it.ai, Object.assign({ attacker: src, target: t, queued: true }, it.die ? { die: it.die, dtype: it.dtype, label: it.name } : {}));
  },
  // A save-based step of a Multiattack ("uses Eye Rays three times", "uses
  // its Mind Thrust twice"): the target's save is rolled — with its
  // conditions, through combat.rollSave — and the damage applied whole or
  // halved. A beholder's ray is rolled on its table first, never one already
  // used this turn, and what the ray does is in the result.
  _queueSave(c, t, ai){
    const a = (this._attacksFor(c) || [])[ai]; if (!a) return;
    this._snapshot(`${c.name} · ${a.name} → ${t.name}`);
    let eff = a, label = a.name, note = '';
    if (a.rays && a.rays.length){
      const q = this._queue || {}, used = q.rays || [];
      let pick = null;
      for (let k = 0; k < 40 && !pick; k++){ const n = this._d(a.rayDie || a.rays.length); const r = a.rays.find(x => x.n === n); if (r && !used.includes(n)) pick = r; }
      pick = pick || a.rays.find(x => !used.includes(x.n)) || a.rays[0];
      q.rays = used.concat([pick.n]);
      eff = { name: pick.name, cond: pick.cond, pushSave: pick.pushSave, save: pick.dc ? { dc: pick.dc, ability: pick.ability, half: pick.half } : null, parts: pick.parts || [] };
      label = a.name + ' — ' + pick.name + ' (' + pick.n + ')';
      note = pick.effect || '';
    }
    if (a.recharge) this._markRechargeSpent(c, a.rechargeAs || a.name);
    this._markUsed(c, a);
    if (!this._queue || (this._queue.i === 0 && !this._queue.legendary && !this._queue.bonus)) this._spend(c, 'actionUsed');
    const C = panelDefs.combat;
    // Cover from the creature to its target counts against a Dexterity save
    // (a ray, a line — it starts at the creature).
    const cov = eff.save && /^dex/i.test(String(eff.save.ability || '')) ? this._coverFor(c, t) : null;
    const sv = eff.save && C && typeof C.rollSave === 'function' ? C.rollSave(t, eff.save.ability, eff.save.dc, { cover: cov && cov.ac || 0, cond: eff.cond && eff.cond.cond }) : null;
    const passed = !!(sv && sv.passed), half = passed && !!(eff.save && eff.save.half);
    if (sv && !passed && a.failDis && (t.hp || 0) > 0) t.mocked = { by: c.id, name: c.name, spell: a.name };
    let detail = sv ? String(eff.save.ability).slice(0, 3).toUpperCase() + ' save ' + (sv.auto ? sv.detail : sv.total + ' vs DC ' + eff.save.dc + ' (' + sv.detail + ')') : '';
    const parts = passed && !half ? [] : (eff.parts || []).map(pt => {
      const r = this._roll(pt.dice), amt = half ? Math.floor(r.total / 2) : r.total;
      detail += (detail ? ' · ' : '') + pt.type + ' ' + r.detail + (half ? ' ÷2' : '');
      return { amt, type: pt.type };
    });
    if (note && !passed) detail += (detail ? ' · ' : '') + note;
    this._resolve({
      attackerId: c.id, attacker: c.name, target: this._order().find(x => x.id === t.id) || t, save: true, queued: true,
      label: label + (sv ? (passed ? ' (saved)' : ' (failed)') : ''),
      total: null, crit: false, hit: true, parts, detail,
      dmg: parts.reduce((s, x) => s + x.amt, 0), type: parts.length ? parts[0].type : '',
      magical: true,
    });
    // (after its damage: a charm that ends when it's hurt isn't ended by its own)
    if (sv && !passed){
      const now = this._order().find(x => x.id === t.id) || t, does = (now.hp || 0) > 0 || now.isPC ? this._failedDoes(c, now, eff, eff.save.dc, eff.save.ability) : '';
      if (does){ this._setResultAppend(`<span class="tv-dmg-note">${esc(does)}</span>`); this._log.unshift(`<strong>${esc(now.name)}</strong>${esc(does)} <span style="opacity:.7">· ${esc(label)}</span>`); save(); panelDefs.combat?._render?.(); this._render(); }
      this._failedMoves(c, now, eff);
    }
  },

  // ─── Action economy ───────────────────────────────────────────────────────
  // A turn is an action, a bonus action, a reaction and movement, and the panel
  // modelled exactly one of them. These three are the ones with a yes/no answer
  // the panel can actually keep: the reaction flag already existed and the
  // tracker already draws it, so this reads the same field rather than a copy.
  //
  // Marked automatically when you roll something, and clickable, because a DM
  // does plenty the panel doesn't model and the pips have to be able to tell
  // the truth about it.
  _spend(c, what){ if (c && !c[what]) { c[what] = true; } },
  // What a monster's row spends: its Bonus Action when the stat block lists
  // it among the Bonus Actions (a basilisk's Petrifying Gaze, a behir's
  // Swallow) — they spent the Action, so the monster lost its attacks.
  _econFor(a){ return a && (a.group === 'bonus' || a.bonusAction) ? 'bonusUsed' : 'actionUsed'; },
  // A monster's healing action: rolled, on itself when it heals itself, else
  // on the creature picked (itself when none is). Its use, its recharge and
  // its action spent.
  _monsterHeal(ai){
    const c = this._active(); if (!c) return;
    const a = this._attacksFor(c)[ai]; if (!a || !a.heal) return;
    const t = a.heal.self ? c : (this._order().find(x => x.id === this._armed) || c);
    this._snapshot(`${c.name} · ${a.name} → ${t.name}`);
    if (this._healApply(c, t, a) === 'pick'){ this._render(); return; }
    if (a.recharge) this._markRechargeSpent(c, a.rechargeAs || a.name);
    this._markUsed(c, a);
    this._spend(c, this._econFor(a));
    save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
  },
  _healApply(c, t, a, after){
    const put = txt => { if (after && this._result) this._setResultAppend('<br>' + txt); else this._setResult(txt, true); this._log.unshift(txt); };
    // A Reel: whoever it holds is dragged to it, the nearest first.
    if (a.heal.reel){
      const rl = a.heal.reel, B = this._bm(), ct = this._tokenFor(c), on = B && B._body && ct && typeof B.pushToken === 'function';
      const held = x => x.id !== c.id && !x.dead && (rl.cond === 'grappled' ? (x.grappledBy || {}).id === c.id && this._hasCond(x, 'grappled') : this._hasCond(x, rl.cond));
      let them = this._order().filter(held);
      if (rl.one && them.length > 1){ const p = them.find(x => x.id === this._armed); if (p) them = [p]; }
      if (rl.one && them.length > 1){ put(`<strong>${esc(c.name)}</strong> — ${esc(a.name)}: pick which one on the right, then press it again`); return 'pick'; }
      const gap = x => { const k = ct && this._tokenFor(x); return k ? Math.max(Math.abs(k.x - ct.x), Math.abs(k.y - ct.y)) : 0; };
      const said = them.sort((x, y) => gap(x) - gap(y)).map(x => { const k = this._tokenFor(x), ok = on && k; return '<strong>' + esc(x.name) + '</strong> ' + this._movedTxt(-rl.ft, ok ? B.pushToken(k.id, { x: ct.x, y: ct.y, size: ct.size || 1 }, -rl.ft, true) : 0, ok); });
      put(`<strong>${esc(c.name)}</strong> — ${esc(a.name)}: ` + (said.length ? said.join(' · ') : 'nobody is ' + esc(rl.cond) + ' by it'));
      return;
    }
    // Temporary hit points (a frost giant's War Cry): the larger of the roll
    // and what it has, not added.
    if (a.heal.temp){
      const r = this._roll(a.heal.dice), q = t.isPC ? this._partyOf(t) : null, i = state.combatants.findIndex(y => y.id === t.id), had = this._tempOf(t);
      if (r.total > had){ if (q) q.tempHp = r.total; else if (i >= 0) state.combatants[i] = Object.assign({}, state.combatants[i], { tempHp: r.total }); }
      put(`<strong>${esc(c.name)}</strong> — ${esc(a.name)}: <strong>${esc(t.name)}</strong> gains <strong>${r.total}</strong> temporary hit points${r.total > had ? '' : ' (kept its ' + had + ')'} <span class="dim">[${esc(r.detail)}]</span>${a.effect && /;/.test(a.effect) ? ' — ' + esc(a.effect.split('; ').slice(1).join('; ')) : ''}`);
      return;
    }
    const r = this._roll(a.heal.dice), C = panelDefs.combat, i = state.combatants.indexOf(t), was = t.hp || 0;
    if (C && i >= 0 && typeof C._applyHpDelta === 'function') C._applyHpDelta(i, r.total, null);
    const now = ((state.combatants[i] || t).hp) || 0;
    put(`<strong>${esc(c.name)}</strong> — ${esc(a.name)}: <strong>${esc(t.name)}</strong> regains <strong>${Math.max(0, now - was)}</strong> hit points <span class="dim">[${esc(r.detail)}] · ${was} → ${now}</span>`);
  },
  _renderEconomy(c){
    const pip = (key, label, title) =>
      `<button class="tv-econ ${c[key] ? 'spent' : ''}" data-tv="econ" data-k="${key}"
               title="${title}" aria-pressed="${!!c[key]}">${label}</button>`;
    // The six a DM actually reaches for. Two of them the panel can enforce:
    // Dodge gives attackers disadvantage, and Disengage suppresses the
    // opportunity attacks this panel already detects. The other four need a
    // movement budget, a visibility model or a chosen target that nothing
    // here tracks, so they are recorded and adjudicated — same rule as the
    // reactions with no mechanics.
    const acts = ['Dash', 'Disengage', 'Dodge', 'Help', 'Hide', 'Ready', 'Grapple', 'Shove prone', 'Shove away'].concat(this._hasCond(c, 'grappled') ? ['Escape'] : []);
    const status = [c.dodging ? 'Dodging' : '', c.readied ? 'Readied' + (c.readied.target ? ' against ' + esc(c.readied.target.name) : '') : '', c.disengaged ? 'Disengaged' : '', c.helping ? 'Helping against ' + esc(c.helping.name) : '',
      c.hidden ? 'Hidden' + (c.hidden.total != null ? ' (Stealth ' + c.hidden.total + ')' : '') : '',
      (mi => mi && (mi.budget != null || mi.moved) ? '<span class="tv-econ-move' + (mi.budget != null && mi.moved > mi.budget ? ' over' : '') + '" title="Moved this turn on the map, of its Speed' + (c.dashes ? ' (with ' + (c.dashes > 1 ? c.dashes + ' Dashes' : 'a Dash') + ')' : '') + '">Moved ' + mi.moved + (mi.budget != null ? ' / ' + mi.budget : '') + ' ft</span>' : '')(this._moveNow(c)),
      (h => h.length ? 'Grappling ' + h.map(o => esc(o.name)).join(', ') : '')(typeof sktHeldBy === 'function' ? sktHeldBy(c) : []),
      this._hasCond(c, 'grappled') && c.grappledBy ? 'Grappled by ' + esc(c.grappledBy.name) + (c.grappledBy.escape ? ' (escape DC ' + c.grappledBy.escape + ')' : '') : '',
      // Swallowed, and what's inside it (Get out / Regurgitate below)
      c.swallowedBy ? (c.swallowedBy.verb ? (c.swallowedBy.verb === 'trapped' ? 'Trapped in ' : 'Engulfed by ') : 'Swallowed by ') + esc(c.swallowedBy.name) + (c.swallowedBy.dead ? ' — its corpse' + (c.swallowedBy.escapeFt ? ': out with ' + c.swallowedBy.escapeFt + ' ft of movement' : '') : '') : '',
      (w => w.length ? (w[0].swallowedBy.verb ? (w[0].swallowedBy.verb === 'trapped' ? 'Holding: ' : 'Engulfed: ') : 'Swallowed: ') + w.map(o => esc(o.name)).join(', ') : '')(this._swallowedIn(c)),
      // On fire, Burning, covered in acid: what it takes each turn
      ...Object.keys(c.ongoing || {}).map(k => { const d = c.ongoing[k]; return !d ? '' : d.attach && !d.parts.length ? esc(d.label.charAt(0).toUpperCase() + d.label.slice(1)) : esc(d.label.charAt(0).toUpperCase() + d.label.slice(1)) + ' · ' + esc(d.parts.map(p => (String(p.dice) === String(p.avg) ? p.avg : p.dice) + ' ' + (p.type || 'hit points')).join(' + ')) + ' a turn' + (d.attach ? ' (on its turns)' : ''); }),
      c.attachedTo ? 'Attached to ' + esc(c.attachedTo.name) + (c.attachedTo.adv ? ' · advantage against it' : '') + (c.attachedTo.noAtk === 'all' ? ' · it doesn’t attack' : c.attachedTo.noAtk ? ' · no ' + esc(c.attachedTo.noAtk) : '') : ''].filter(Boolean);
    return `<div class="tv-econ-bar">
      ${pip('actionUsed', 'Action', 'This turn&rsquo;s action')}
      ${pip('bonusUsed', 'Bonus', 'This turn&rsquo;s bonus action')}
      ${pip('reactionUsed', 'Reaction', 'Refreshes at the start of its own turn')}
      ${status.map(t => `<span class="tv-econ-status">${t}</span>`).join('')}
      ${c.hidden ? '<button class="tv-econ-more" data-tv="unhide" title="Found, or gave itself away">Reveal</button>' : ''}
      ${Object.keys(c.ongoing || {}).map(k => { const d = c.ongoing[k]; return !d ? ''
        : d.attach ? `<button class="tv-econ-more" data-tv="ogend" data-k="${esc(k)}" data-how="${d.check ? 'check' : 'act'}" title="Its action${d.check ? ', and a DC ' + d.check.dc + ' ' + esc(d.check.ab.toUpperCase()) + ' check' : ''}: ${esc(d.by)} pulled off">Detach ${esc(d.by)}${d.check ? ' (DC ' + d.check.dc + ')' : ''}</button>`
        : d.burning ? `<button class="tv-econ-more" data-tv="ogend" data-k="${esc(k)}" data-how="roll" title="Its action: it drops prone and rolls on the ground, and the fire goes out">Drop &amp; roll</button>`
        : d.check ? `<button class="tv-econ-more" data-tv="ogend" data-k="${esc(k)}" data-how="check" title="Its action, and a DC ${d.check.dc} ${esc(d.check.ab.toUpperCase())} check: made, the fire is out">Put out (DC ${d.check.dc})</button>`
        : `<button class="tv-econ-more" data-tv="ogend" data-k="${esc(k)}" data-how="act" title="Its action: ${d.key === 'covered' ? 'scraped or washed off' : 'the fire doused'}">${d.key === 'covered' ? 'Scrape off' : 'Put out'}</button>`; }).join('')}
      ${c.attachedTo ? `<button class="tv-econ-more" data-tv="selfdetach" title="5 ft of its movement">Detach</button>` : ''}
      ${c.swallowedBy && c.swallowedBy.verb && c.swallowedBy.escape ? (e => `<button class="tv-econ-more" data-tv="engesc" title="${esc(e.how === 'check' ? 'Its action: a DC ' + e.dc + ' ' + e.ab.toUpperCase() + ' check. Made, it escapes to a space within 5 ft' : 'A DC ' + e.dc + ' ' + e.ab.toUpperCase() + ' save, at the ' + (e.at || 'end') + ' of its turn. Made, it escapes')}">Escape (DC ${e.dc} ${esc(e.ab.toUpperCase())}${e.how === 'save' ? ' save' : ''})</button>`)(c.swallowedBy.escape) : ''}
      ${c.swallowedBy ? `<button class="tv-econ-more" data-tv="unswallow" title="${esc(c.swallowedBy.dead ? 'Crawls out of the corpse' + (c.swallowedBy.escapeFt ? ' (' + c.swallowedBy.escapeFt + ' ft of movement)' : '') + ', prone' : c.swallowedBy.verb ? 'Out, however it got out: no longer ' + (c.swallowedBy.blinded ? 'blinded or ' : '') + 'restrained by it' : 'Regurgitated or out: no longer blinded or restrained by it, and prone')}">${c.swallowedBy.verb && c.swallowedBy.escape ? 'Out' : 'Get out'}</button>` : ''}
      ${this._swallowedIn(c).length ? `<button class="tv-econ-more" data-tv="regurg" title="${esc((this._swallowedIn(c)[0].swallowedBy.verb ? 'Lets out what it holds' : 'Everything it swallowed comes out, prone') + ((r => r ? '. If it takes ' + r.dmg + ' damage or more on a single turn from inside, a DC ' + r.dc + ' Constitution save at the end of that turn, or this' : '')((this._swallowedIn(c)[0].swallowedBy || {}).regurg)))}">${this._swallowedIn(c)[0].swallowedBy.verb ? 'Release' : 'Regurgitate'}</button>` : ''}
      ${c.id === state.activeCombatantId && this._hasCond(c, 'prone') && !this._incap(c) && (c.hp || 0) > 0 ? '<button class="tv-econ-more" data-tv="standup" title="Standing up costs half its Speed">Stand up</button>' : ''}
      <button class="tv-econ-more ${this._stdOpen ? 'on' : ''}" data-tv="stdopen" aria-expanded="${this._stdOpen}"
        title="Dash, Disengage, Dodge, Help, Hide, Ready">${this._stdOpen ? '▾' : '▸'} Other actions</button>
      ${!this._stdOpen ? '' : acts.map(a => `<button class="btn tv-econ-act ${(a === 'Dodge' && c.dodging) || (a === 'Disengage' && c.disengaged) ? 'primary' : ''}"
          data-tv="stdact" data-a="${a}"
          title="${a === 'Dodge' ? 'Attacks against this creature have disadvantage until the start of its next turn — applied automatically'
                  : a === 'Disengage' ? 'Its movement provokes no opportunity attacks for the rest of this turn — applied automatically'
                  : a === 'Help' ? 'Pick the enemy on the right first: the next attack roll an ally makes against it has advantage, until the start of this creature\'s next turn — applied automatically'
                  : a === 'Hide' ? 'A Stealth check (DC 15; in the 2014 rules, the enemies\' best passive Perception). Hidden, its attacks have advantage and attacks against it disadvantage, until it attacks or is found — applied automatically'
                  : a === 'Escape' ? 'An Athletics or Acrobatics check against the grapple’s escape DC (in the 2014 rules, with none written, a contest with the grappler’s Athletics). Made, the grapple ends — applied automatically'
                  : a === 'Grapple' ? 'Pick the creature on the right first: one of its attacks. 2024 — it makes a Strength or Dexterity save (its better) against 8 + Strength modifier + proficiency bonus; 2014 — Athletics against its Athletics or Acrobatics. Lost, it is grappled by this creature — applied automatically'
                  : a === 'Shove prone' || a === 'Shove away' ? 'Pick the creature on the right first: one of its attacks, the same contest as a grapple. Lost, it is ' + (a === 'Shove prone' ? 'knocked prone' : 'pushed 5 ft away (its token moved on the map)') + ' — applied automatically'
                  : a === 'Ready' ? 'Hold the action for a trigger (aimed at the creature picked on the right, if any): on anyone&rsquo;s turn, Take it spends the reaction and rolls it here. Lapses at the start of its next turn'
                  : 'Take the ' + a + ' action: spends the action and logs it'}"
          >${a}</button>`).join('')}
    </div>`;
  },
  // A character's creatures (their sheet's Extras: a griffon, a young winter
  // wolf), on their turn — the ones not yet in the fight, one click from it.
  _renderCompanions(c){
    const p = c && c.isPC ? this._partyOf(c) : null;
    const list = (p && p.extras) || []; if (!list.length) return '';
    const inFight = x => this._order().some(o => o.extraOf && o.extraOf.pc === p.id && o.extraOf.name === x.name);
    const out = list.map((x, i) => ({ x, i })).filter(({ x }) => !inFight(x));
    if (!out.length) return '';
    return `<div class="tv-companions"><span class="tv-companions-l">${esc(p.name)}&rsquo;s creatures</span>`
      + out.map(({ x, i }) => `<span class="tv-comp"><b>${esc(x.name)}</b> <span class="dim">${x.hp ?? 0}/${x.hpMax ?? 0} HP</span>
        <button class="btn small" data-tv="addextra" data-i="${i}" title="Add ${esc(x.name)} to the fight, right after ${esc(p.name)} — its hit points stay in step with the sheet">Add to the fight</button></span>`).join('')
      + '</div>';
  },
  // Others holding a readied action, while `c` is up: each with Take it
  // (its reaction) and Let it go. Not one that can't take reactions now.
  // A spell a character cast on their own sheet or phone that its targets
  // save against (Fireball, Hold Person): the saves one click away, filled
  // in — save, DC, damage at the slot. Stays until run or dismissed.
  _castReqs(){
    return (state.party || []).filter(p => p && Array.isArray(p.castReq) && p.castReq.length && this._order().some(c => c.id === p.id))
      .flatMap(p => p.castReq.map(r => ({ p, r })));
  },
  // A damage roll a player made on their own phone, in the last ten
  // minutes and not yet applied: one click puts it on the creature picked on
  // the right, through the same path as a typed total (resistances,
  // concentration, reactions). Per character: an attack waiting on its
  // damage; or each damage roll since its latest attack, oldest first — a
  // weapon's and its Sneak Attack, rolled one after the other. Only the
  // last was offered: Zoey's blade damage went nowhere once her Sneak Attack
  // was rolled. (A roll made over — Savage Attacker's better dice — drops
  // the one it replaces: sktKeepRoll.)
  _dmgRolls(){
    const now = Date.now();
    return (state.party || []).filter(p => p && this._order().some(c => c.id === p.id)).flatMap(p => {
      // (and a heal for several rolled here, by a feature: 'tv')
      const live = (p.rolls || []).filter(x => x && (x.kind === 'damage' || x.kind === 'attack') && (x.from === 'player' || x.from === 'tv') && now - (x.at || 0) < 10 * 60 * 1000);
      const k = live.findIndex(x => x.kind === 'attack');
      const group = k < 0 ? live : k === 0 ? live.slice(0, 1) : live.slice(0, k);
      return group.filter(r => !r.applied && !r.dropped).reverse().map(r => ({ p, r }));
    });
  },
  _renderDmgRolls(){
    const list = this._dmgRolls(); if (!list.length) return '';
    const t = this._armed && this._order().find(x => x.id === this._armed);
    return list.map(({ p, r }) => r.kind === 'attack' ? this._renderAtkRoll(p, r, t) : r.type === 'hit points' ? this._renderHealRoll(p, r, t) : `<div class="tv-readied tv-dmgroll">🎲 <span><strong>${esc(p.name)}</strong> rolled <strong>${+r.total}</strong>${r.type ? ' ' + esc(r.type) : ''} damage${r.crit ? ' (crit)' : ''} <span class="dim">— ${esc(r.label)}</span>${+r.over ? ' · <strong>' + this._dmgMore(r) + '</strong> more <span class="dim">(' + (+r.over) + ' already applied)</span>' : ''}</span>
        <button class="btn small primary" data-tv="dmgapply" data-p="${esc(p.id)}" data-id="${esc(r.id || '')}"${t && t.id !== p.id ? '' : ' disabled title="Pick the creature it hit on the right"'}>${t && t.id !== p.id ? 'Apply to ' + esc(t.name) : 'Apply to…'}</button>
        <button class="btn small" data-tv="dmgdrop" data-p="${esc(p.id)}" data-id="${esc(r.id || '')}" title="Not for this fight">Dismiss</button></div>`).join('');
  },
  // A heal a player rolled (Cure Wounds, Healing Word): to the creature
  // picked on the right — the caster too — or the caster. It was offered as
  // damage: "rolled 6 hit points damage — Apply to Ally" took 6 hit points
  // off the ally it was meant to heal.
  _renderHealRoll(p, r, t){
    const c = this._order().find(x => x.id === p.id), to = t || c;
    // A spell that heals several ("up to six creatures"): each picked in turn, once.
    const done = r.healed || [], again = !!to && done.includes(to.id), many = +r.many > 1 ? ' (' + (done.length + 1) + ' of ' + r.many + ')' : '';
    return `<div class="tv-readied tv-dmgroll tv-healroll">💚 <span><strong>${esc(p.name)}</strong> rolled <strong>${+r.total}</strong> ${r.temp ? 'temporary hit points' : 'hit points of healing'} <span class="dim">— ${esc(r.label)}${done.length ? ' · ' + done.length + ' healed' : ''}</span></span>
        <button class="btn small primary" data-tv="dmgapply" data-p="${esc(p.id)}" data-id="${esc(r.id || '')}"${to && !again ? '' : ' disabled'}${again ? ' title="Already healed by this one"' : ''}>${to ? (r.temp ? 'Give ' : 'Heal ') + esc(to.name) + many : 'Heal…'}</button>
        <button class="btn small" data-tv="dmgdrop" data-p="${esc(p.id)}" data-id="${esc(r.id || '')}" title="Not for this fight">Dismiss</button></div>`;
  },
  // A player's attack roll against the creature picked on the right: hit or
  // miss on its AC, with the cover the panel knows of (a natural 20 always
  // hits and is a crit; a natural 1 always misses).
  _renderAtkRoll(p, r, t){
    const c = this._order().find(x => x.id === p.id);
    let verdict = '<span class="dim">pick the creature it was aimed at, on the right</span>';
    if (t && c && t.id !== c.id){
      const cov = this._coverFor(c, t), ac = (sktAcOf(t) || 10) + (cov.ac || 0);
      const hit = !cov.total && (r.crit || (!r.fumble && (+r.total || 0) >= ac));
      verdict = cov.total ? esc(t.name) + ' has total cover'
        : (hit ? '<span class="hit">' + (r.crit ? 'critical hit' : 'hits') + '</span>' : '<span class="miss">misses</span>') + ' ' + esc(t.name)
          + ' <span class="dim">(AC ' + ac + (cov.ac ? ', ' + this._coverNote(cov) : '') + (r.fumble ? ', natural 1' : r.crit ? ', natural 20' : '') + ')' + (t.distracted && (t.distracted.any || t.distracted.by !== c.id) ? ' · this attack has advantage: ' + esc(t.distracted.any || 'distracted by ' + t.distracted.name) : '') + '</span>';
    }
    return `<div class="tv-readied tv-atkroll">🎯 <span><strong>${esc(p.name)}</strong> rolled <strong>${+r.total}</strong> to hit <span class="dim">— ${esc(r.label)}</span>: ${verdict}</span>
        <button class="btn small" data-tv="dmgdrop" data-p="${esc(p.id)}" data-id="${esc(r.id || '')}" title="Done with it">Dismiss</button></div>`;
  },
  // What a roll made over from one already applied adds to it (sktKeepRoll's over).
  _dmgMore(r){ return Math.max(0, (+r.total || 0) - (+r.over || 0)); },
  _dmgRollAct(pid, rid, apply){
    const p = (state.party || []).find(x => x.id === pid); if (!p) return;
    const r = (p.rolls || []).find(x => x && (x.kind === 'damage' || (!apply && x.kind === 'attack')) && (x.id || '') === (rid || '')); if (!r || r.applied) return;
    if (!apply){ const mt = r.kind === 'attack' ? this._order().find(x => x.id === this._armed) : null; if (mt && mt.distracted && (mt.distracted.any || mt.distracted.by !== pid)) mt.distracted = undefined;
      r.dropped = true; save(); this._render(); return; }
    const t = this._order().find(x => x.id === this._armed); const c = this._order().find(x => x.id === pid);
    if (r.type === 'hit points'){
      const to = t || c, C = panelDefs.combat, i = to ? state.combatants.findIndex(x => x.id === to.id) : -1;
      if (!to || i < 0 || !C || typeof C._applyHpDelta !== 'function' || (r.healed || []).includes(to.id)) return;
      this._snapshot(`${p.name} · ${r.label} → ${to.name}`);
      r.healed = (r.healed || []).concat([to.id]);
      if (!(+r.many > 1) || r.healed.length >= +r.many) r.applied = true;
      if (r.temp){
        const n = Math.max(0, +r.total || 0), q = to.isPC ? this._partyOf(to) : null, rec = q || state.combatants[i];
        const had = +rec.tempHp || 0;
        if (n > had){ if (q) q.tempHp = n; else state.combatants[i] = Object.assign({}, state.combatants[i], { tempHp: n }); }
        this._log.unshift(`<strong>${esc(p.name)}</strong> — ${esc(r.label)} → ${esc(to.name)} · ${n} temporary HP`);
        this._setResult(`<strong>${esc(to.name)}</strong> has <strong>${Math.max(n, had)}</strong> temporary hit points${n > had ? '' : ' <span class="dim">(it kept its ' + had + ': they don’t stack)</span>'} <span class="dim">(${esc(r.label)})</span>.`, true);
        save(); panelDefs.party?._render?.(); panelDefs.combat?._render?.(); this._render();
        return;
      }
      const before = +state.combatants[i].hp || 0;
      C._applyHpDelta(i, Math.max(0, +r.total || 0), null);
      const got = Math.max(0, (+state.combatants[i].hp || 0) - before);
      this._log.unshift(`<strong>${esc(p.name)}</strong> — ${esc(r.label)} → ${esc(to.name)} · +${got} HP`);
      this._setResult(`<strong>${esc(to.name)}</strong> regains <strong>${got}</strong> hit points <span class="dim">(${esc(r.label)}, ${+r.total} rolled)</span>.`, true);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    if (!t || !c || t.id === c.id) return;
    // Magical when the sheet's weapon is, or a spell: past "nonmagical" resistance.
    const sh = p.sheet || {}, base = String(r.label || '').replace(/\s*\((crit|two hands|level \d+|Savage Attacker|\+ [^)]*)\)/gi, '').replace(/\s+damage$/i, '').trim();
    const row = (sh.attacks || []).find(a => a && a.name === base);
    const spell = (sh.spells || []).some(n => String(n && (n.name || n)).replace(/\s*[\[(].*$/, '').trim() === base);
    // What that hit does besides (rolled here it did; applied from a phone it
    // was only the damage): Sap, Slow, Topple, Ray of Frost's slowing, Starry
    // Wisp, Chill Touch. Vex, Cleave and Graze the phone does itself.
    const ar = +r.over ? null : this._attacksFor(c).find(a => a && a.pc && a.name === base) || null;
    this._snapshot(`${c.name} · ${r.label} → ${t.name}`);
    r.applied = true;
    if (ar && t.distracted && (t.distracted.any || t.distracted.by !== c.id)) t.distracted = undefined;   // (that was the next attack on it)
    this._resolve({ phone: !!ar, mastery: ar && !ar.spell && /^(?:sap|slow|topple|push)$/i.test(ar.mastery || '') ? ar.mastery : '', masteryMod: ar ? parseInt((/[+-]\d+(?!\d*d)/.exec(String(ar.dmgText || '').replace(/\s+/g, '')) || ['0'])[0], 10) || 0 : 0, hitSlow: !!(ar && ar.hitSlow), stopRx: ar && ar.stopRx || '', hitOutline: !!(ar && ar.hitOutline), noHeal: ar && ar.noHeal || null, advHit: ar && ar.advHit || '',
                     attackerId: c.id, attacker: c.name, label: r.label, target: t, total: null, crit: !!r.crit, hit: true,
                    dmg: this._dmgMore(r), type: r.type || '', detail: +r.over ? 'their roll, ' + (+r.over) + ' of it applied before' : 'their roll', magical: row ? !!(row.magic || row.spell) : spell });
    // (a Ring of the Ram's: pushed straight away from them)
    const pm = /\bpushed (\d+) ft\b/.exec(r.label || ''), B = panelDefs.battlemap, tt = pm && B && B._body && this._tokenFor(t), ct = tt && this._tokenFor(c);
    if (ct){ const ft = B.pushToken(tt.id, { x: ct.x, y: ct.y }, +pm[1], true); this._log.unshift(`<strong>${esc(t.name)}</strong> is pushed ${ft || 0} ft`); }
    save();
  },
  _renderCastReqs(){
    const list = this._castReqs(); if (!list.length) return '';
    const first = c => { const n = String(c.name).split(' ')[0]; return this._order().filter(x => String(x.name).split(' ')[0] === n).length > 1 ? c.name : n; };
    return list.map(({ p, r }) => r.dispel ? this._renderDispel(p, r) : r.cure ? this._renderCure(p, r) : r.who ? `<div class="tv-readied tv-castreq tv-castwho">📜 <span><strong>${esc(p.name)}</strong> ${r.gear ? 'used' : 'cast'} <strong>${esc(r.spell)}</strong>${r.lvl ? ' (level ' + r.lvl + ')' : ''} — ${r.dying ? 'who does it stabilize' : r.self ? 'put the duplicates up' : /Invisibility$/.test(r.spell) ? 'who turns invisible' : r.gone ? 'who comes back' : 'on whom'}${r.self ? ':' : '?'}${r.who > 1 ? ' <span class="dim">(' + (r.on || []).length + ' of ' + r.who + ')</span>' : ''}</span>
        ${r.opts ? `<span class="tv-advbar tv-castopts" role="group" aria-label="${esc(r.spell)}: which">${r.opts.map(o => `<button class="btn small${r.opt === o ? ' primary' : ''}" data-tv="castgrow" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-o="${esc(o)}" aria-pressed="${r.opt === o}">${esc(o)}</button>`).join('')}</span>` : ''}
        ${this._order().filter(x => this._sideOf(x) === 'party' && !(r.on || []).includes(x.id) && (!r.self || x.id === p.id) && (r.spell !== 'Warding Bond' || x.id !== p.id) && (!r.gone || x.dead) && (!r.dying || (!x.dead && !x.stable && !((x.hp || 0) > 0)))).sort((a, b) => (b.id === p.id) - (a.id === p.id)).map(x => `<button class="btn small" data-tv="castwho" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-t="${esc(x.id)}" title="${esc(x.name)}">${esc(first(x))}</button>`).join('')}${r.gone && !this._order().some(x => x.dead && this._sideOf(x) === 'party') ? '<span class="dim">none of the party is dead</span>' : ''}${r.dying && !this._order().some(x => !x.dead && !x.stable && !((x.hp || 0) > 0) && this._sideOf(x) === 'party') ? '<span class="dim">none of the party is dying</span>' : ''}
        <button class="btn small" data-tv="castdrop" data-p="${esc(p.id)}" data-id="${esc(r.id)}">Dismiss</button></div>` : `<div class="tv-readied tv-castreq">📜 <span><strong>${esc(p.name)}</strong> ${r.gear ? 'threw' : r.feature ? 'used' : 'cast'} <strong>${esc(r.spell)}</strong>${r.lvl ? ' (level ' + r.lvl + ')' : ''} — ${esc(r.ab)} save DC ${+r.dc}${r.dice ? ', ' + esc(r.dice) + (r.type ? ' ' + esc(r.type) : '') + (r.full ? ', saved or not' : r.half ? ', half on a save' : '') : ''}${(f => f.length ? ' — fails: ' + esc(f.join(', ')) : '')([r.cond && r.cond.cond ? String(r.cond.cond).toLowerCase() + (r.cond.then ? ', then ' + r.cond.then.toLowerCase() : '') : '', r.ongoing && r.gear ? r.ongoing.label : '', r.push ? 'pushed ' + r.push + ' ft' : '', r.flee ? 'runs with its reaction' : '', r.failDis ? 'disadvantage on its next attack' : ''].filter(Boolean))}${r.area && r.area.zone && r.area.zone.later ? ' <span class="dim">(' + [r.area.zone.enter ? 'walking in' : '', r.area.zone.start ? 'starting a turn there' : r.area.zone.end ? 'ending a turn there' : ''].filter(Boolean).join(', or ') + ')</span>' : ''}${r.onSave ? ' <span class="dim">(a success: ' + esc(r.onSave) + ')</span>' : ''}</span>
        ${r.grow ? `<span class="tv-advbar" role="group" aria-label="Enlarge or reduce">${['Enlarge', 'Reduce'].map(o => `<button class="btn small${r.grow === o ? ' primary' : ''}" data-tv="castgrow" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-o="${o}" aria-pressed="${r.grow === o}">${o}</button>`).join('')}</span><span class="dim">Willing:</span>${this._order().filter(x => this._sideOf(x) === 'party').map(x => `<button class="btn small" data-tv="castwho" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-t="${esc(x.id)}" title="${esc(x.name)}">${esc(first(x))}</button>`).join('')}` : ''}
        ${r.opts ? `<span class="tv-advbar tv-castopts" role="group" aria-label="${esc(r.spell)}: which">${r.opts.map(o => `<button class="btn small${r.opt === o ? ' primary' : ''}" data-tv="castgrow" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-o="${esc(o)}" aria-pressed="${r.opt === o}">${esc(o)}</button>`).join('')}</span>` : ''}
        ${r.area && !this._castAreaLaid(p, r) ? `<button class="btn small" data-tv="castarea" data-p="${esc(p.id)}" data-id="${esc(r.id)}" title="Lay its area on the battle map, the right shape and size">Place the area</button>` : ''}
        <button class="btn small primary" data-tv="castrun" data-p="${esc(p.id)}" data-id="${esc(r.id)}">${r.grow ? 'Unwilling: the save' : 'Run the saves'}</button>
        ${r.spell === 'Polymorph' ? `<button class="btn small" data-tv="castpoly" data-p="${esc(p.id)}" data-id="${esc(r.id)}" title="An ally, or anyone who lets it happen">Willing: pick the form</button>` : ''}
        <button class="btn small" data-tv="castdrop" data-p="${esc(p.id)}" data-id="${esc(r.id)}" title="Not needed">Dismiss</button></div>`).join('');
  },
  // The area laid on the map for a cast.
  _castAreaLaid(p, r){ const B = panelDefs.battlemap; return ((B && B._drawings) || []).filter(t => t && t.k === 'tpl' && t.cast === p.id && t.spell === r.spell).pop() || null; },
  // Lesser Restoration and the like: what it can take off, and whom from.
  _curable(r){
    return this._order().filter(x => this._sideOf(x) === 'party' && !x.dead).flatMap(x => (x.conditions || []).filter(k => r.cure.includes(String(k).toLowerCase()))
      .map(k => ({ k: x.id + ':' + k, id: x.id, cond: k, name: x.name })).concat((lv => lv && r.cure.includes('exhausted') ? [{ k: x.id + ':exh', id: x.id, exh: lv, cond: 'a level of exhaustion (' + lv + ' to ' + (lv - 1) + ')', name: x.name }] : [])(panelDefs.combat._exhLevel(x))).concat(r.cure.includes('drained') ? sktScoreLosses(x.isPC ? (state.party || []).find(p => p && p.id === x.id) : x).map(y => ({ k: x.id + ':sc:' + y.ab, id: x.id, sc: y.ab, cond: 'the drain (' + y.text + ')', name: x.name })) : []));
  },
  _renderCure(p, r){
    const on = this._curable(r);
    return `<div class="tv-readied tv-castreq tv-castwho">📜 <span><strong>${esc(p.name)}</strong> cast <strong>${esc(r.spell)}</strong> — ${on.length ? 'what does it end?' : 'nobody in the party is ' + esc(r.cure.slice(0, -1).join(', ') + (r.cure.length > 1 ? ' or ' : '') + r.cure[r.cure.length - 1])}</span>
        ${on.map(x => `<button class="btn small" data-tv="castwho" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-t="${esc(x.k)}">${esc(x.name + ': ' + x.cond)}</button>`).join('')}
        <button class="btn small" data-tv="castdrop" data-p="${esc(p.id)}" data-id="${esc(r.id)}">Dismiss</button></div>`;
  },
  // Dispel Magic: the spells at work that somebody has to keep up, each ended
  // by its button; one of a higher level than the slot says the check first.
  _renderDispel(p, r){
    const on = panelDefs.combat._spellsOn(), lv = +r.lvl || 3;
    return `<div class="tv-readied tv-castreq tv-castwho">📜 <span><strong>${esc(p.name)}</strong> cast <strong>Dispel Magic</strong> (level ${lv}) — ${on.length ? 'which ends?' : 'no spell here to end but what you keep track of yourselves'}</span>
        ${on.map(x => `<button class="btn small" data-tv="castwho" data-p="${esc(p.id)}" data-id="${esc(r.id)}" data-t="${esc(x.k)}" title="${esc(x.by + '’s ' + x.spell + (x.lvl > lv ? ': above level ' + lv + ', so a spellcasting ability check, DC ' + (10 + x.lvl) + ', or it stays' : ': ends at once'))}">${esc(x.label)}${x.lvl > lv ? ' <span class="dim">(DC ' + (10 + x.lvl) + ' check)</span>' : ''}</button>`).join('')}
        <button class="btn small" data-tv="castdrop" data-p="${esc(p.id)}" data-id="${esc(r.id)}">${(r.on || []).length ? 'Done' : 'Dismiss'}</button></div>`;
  },
  _castReqAct(pid, rid, run){
    const p = (state.party || []).find(x => x.id === pid); if (!p || !Array.isArray(p.castReq)) return;
    const r = p.castReq.find(x => x.id === rid); if (!r) return;
    const drop = () => { const q = (state.party || []).find(x => x.id === pid); if (q && Array.isArray(q.castReq)) q.castReq = q.castReq.filter(x => x.id !== rid); save(); this._render(); };
    if (!run) return drop();
    if ((r.opts || []).includes(run)){ r.opt = run; save(); return this._render(); }
    if (run === 'Enlarge' || run === 'Reduce'){ r.grow = run; save(); return this._render(); }
    const C = panelDefs.combat; if (!C || typeof C.openAreaSave !== 'function') return;
    // Put on someone, no save: each one picked, up to what the slot gives.
    if (String(run).indexOf('who:') === 0 && r.cure){
      const x = this._curable(r).find(y => y.k === run.slice(4)); if (!x) return this._render();
      this._snapshot(`${p.name} · ${r.spell} → ${x.name}`);
      const at = this._order().findIndex(y => y.id === x.id), now = x.sc ? 'has their ' + SKT_SCORE_NAME[x.sc] + ' back' : x.exh ? 'is down to exhaustion ' + (x.exh - 1) : 'is no longer ' + x.cond;
      if (x.sc){ C._restoreScore(this._order()[at], x.sc); save(); panelDefs.party?._render?.(); } else if (x.exh) C._setExhaustion(at, x.exh - 1); else C._removeCond(at, x.cond); C._log(x.name + ' ' + now + ' (' + r.spell + ')');
      this._setResult(`<strong>${esc(x.name)}</strong> ${esc(now)} <span class="dim">(${esc(r.spell)})</span>`, true);
      drop(); C._render(); return;
    }
    if (String(run).indexOf('who:') === 0 && r.dispel){
      const x = C._spellsOn().find(y => y.k === run.slice(4)); if (!x) return this._render();
      this._snapshot(`${p.name} · Dispel Magic → ${x.label}`);
      C._dispel(x); r.on = (r.on || []).concat([x.k]);
      this._setResult(`<strong>${esc(x.label)}</strong> ends <span class="dim">(Dispel Magic)</span>`, true);
      // (a creature can have more than one on it: the card stays while any is left)
      if (!C._spellsOn().length) drop();
      save(); C._render(); this._render(); return;
    }
    if (String(run).indexOf('who:') === 0){
      const tid = run.slice(4), t = this._order().find(x => x.id === tid); if (!t || (r.on || []).includes(tid)) return;
      this._snapshot(`${p.name} · ${r.spell} → ${t.name}`);
      // (cast again: off whoever had the last one)
      if (!(r.on || []).length) C._endHeld((by, spell) => by === p.id && spell === r.spell);
      if (r.spell === 'Warding Bond' && tid === p.id) return showToast('Warding Bond goes on another creature');
      r.on = (r.on || []).concat([tid]);
      if (!/Invisibility$/.test(r.spell)){
        const what = C._applyOn(tid, r.spell, r.lvl, p.id, r.opt || r.grow);
        this._setResult(r.gone ? `<strong>${esc(t.name)}</strong> is alive again, with 1 hit point <span class='dim'>(Revivify)</span>` : r.dying ? `<strong>${esc(t.name)}</strong> is <strong>stable</strong> <span class="dim">(${esc(r.spell)})</span>` : `<strong>${esc(t.name)}</strong> has <strong>${esc(r.spell)}</strong>${what ? ' <span class="dim">(' + esc(what) + ')</span>' : ''}`, true);
        if (r.on.length >= (r.who || 1)) drop();
        save(); C._render(); panelDefs.party?._render?.(); this._render(); return;
      }
      C._applyInvis(tid, p.id, r.spell);
      this._setResult(`<strong>${esc(t.name)}</strong> is <strong>Invisible</strong> <span class="dim">(${esc(r.spell)}: while ${esc(p.name)} concentrates${r.spell === 'Invisibility' ? ', or until they attack, deal damage or cast a spell' : ''})</span>.`, true);
      if (r.on.length >= r.who) drop();
      save(); C._render(); this._render(); return;
    }
    if (run === 'area'){ if (r.area && typeof csLayArea === 'function') csLayArea(p.id, r.area); return; }
    if (run === 'poly') return C.openPolymorph({ by: p.id, done: drop });
    // (each roll with its own type when the request says: Flame Strike's fire and radiant)
    const parts = Array.isArray(r.parts) && r.parts.length ? r.parts.map(x => ({ dice: String(x.dice).replace(/\s+/g, ''), type: x.type || r.type || '' }))
      : r.dice ? String(r.dice).split(/\s*\+\s*(?=\d*d\d)/).map(d => ({ dice: d.replace(/\s+/g, ''), type: r.type || '' })) : [];
    // (its area on the map: whoever is in it is ticked, its caster too where it isn't theirs)
    const laid = this._castAreaLaid(p, r), inside = laid ? panelDefs.battlemap._areaTargets(laid) : [];
    C.openAreaSave({ name: p.name + ' · ' + r.spell, ab: r.ab, dc: r.dc, parts, half: r.half !== false, full: !!r.full, exclude: inside.includes(p.id) ? null : p.id, spell: !r.gear, spare: r.spare || '', cond: r.grow ? { cond: r.grow === 'Reduce' ? 'Reduced' : 'Enlarged', dur: { kind: 'rounds', left: 10 }, concSpell: r.spell } : r.cond && r.opt ? Object.assign({}, r.cond, { curse: SKT_CURSES[r.opt] }) : r.cond || null, ongoing: r.ongoing || null,
      targets: inside.length ? inside : this._armed && this._armed !== p.id ? [this._armed] : [], src: { id: p.id, name: p.name },
      onApplied: rolled => {
        if (laid && laid.zone && rolled) C._zoneMark(laid, rolled.rows.map(x => x.id));   // (once a turn)
        drop(); this._saveElse(pid, r, rolled);
        // A failed save against Polymorph: into what?
        const hit = r.spell === 'Polymorph' && rolled ? (rolled.rows.find(x => !x.passed) || {}).id : null;
        if (hit) setTimeout(() => C.openPolymorph({ by: p.id, target: hit }), 0);
        else if (r.spell === 'Polymorph' && rolled && rolled.rows.length){ const q = (state.party || []).find(x => x.id === pid); if (q && q.concentration === 'Polymorph'){ q.concentration = null; save(); } }
      } });
  },
  // Forced movement in words: what it was, or what to move when no map did.
  _movedTxt(ft, moved, on){
    if (ft < 0) return moved ? 'pulled ' + moved + ' ft closer' : on ? 'held beside it' : 'pulled ' + (ft === -999 ? 'beside it' : 'up to ' + -ft + ' ft closer') + ' (move its token)';
    return moved ? 'pushed ' + moved + ' ft away' : 'pushed up to ' + ft + ' ft away (move its token)';
  },
  _sizeOk(t, max){
    if (!max) return true;
    const SZ = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
    return SZ.indexOf(String(t.isPC ? (((this._partyOf(t) || {}).sheet || {}).size || 'Medium') : ((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium')).toLowerCase().split(/\s/)[0]) <= SZ.indexOf(max);
  },
  // What a cast's save does besides damage and a condition, to each that
  // failed: pushed (on the map), made to flee with its reaction, at
  // disadvantage on its next attack.
  _saveElse(pid, r, rolled){
    if (!r || !(r.push || r.flee || r.failDis || r.exh) || !rolled) return;
    const B = panelDefs.battlemap, C = panelDefs.combat, me = state.combatants.find(x => x.id === pid), by = (me && B && B._body && this._tokenFor(me)) || null, from = by ? { x: by.x, y: by.y, size: by.size || 1 } : null, said = [];
    // (the farthest are pushed first, the nearest pulled first: the way is clear)
    const far = x => { const t = from && r.push && state.combatants.find(y => y.id === x.id), k = t && this._tokenFor(t); return k ? Math.max(Math.abs(k.x - from.x), Math.abs(k.y - from.y)) * (r.push > 0 ? -1 : 1) : 0; };
    rolled.rows.filter(x => !x.passed).sort((a, b) => far(a) - far(b)).forEach(x => {
      const t = state.combatants.find(y => y.id === x.id); if (!t || t.dead) return;
      if (r.push && this._sizeOk(t, r.max)){ const tk = from && this._tokenFor(t), ft = tk ? B.pushToken(tk.id, from, r.push, !!r.snap) : 0; said.push(t.name + (r.npc ? ' ' + this._movedTxt(r.push, ft, !!tk) : ' is pushed ' + (ft || r.push) + ' ft')); }
      if (!((t.hp || 0) > 0)) return;
      if (r.flee){ const had = !t.reactionUsed && !this._incap(t); if (had) t.reactionUsed = true; said.push(t.name + (had ? ' uses its reaction to run, as far from ' + (me ? me.name : 'the caster') + ' as it can' : ' has no reaction to run with')); }
      if (r.exh && !C._condImmune(t, 'exhaustion')){ const q = (t.isPC && this._partyOf(t)) || t, n = Math.min(6, (+q.exhaustion || 0) + 1); q.exhaustion = n; said.push(t.name + ' has ' + n + ' level' + (n === 1 ? '' : 's') + ' of Exhaustion'); }
      if (r.failDis){ t.mocked = { by: pid, name: me ? me.name : '', spell: r.spell }; said.push(t.name + ' has disadvantage on its next attack'); }
    });
    if (!said.length) return;
    const line = r.spell + ': ' + said.join(' · '); C._log(line); this._log.unshift(esc(line)); if (typeof showToast === 'function') showToast(line);
    this._setResult(esc(line) + '.', true); save(); C._render(); this._render();
  },
  _renderReadied(c){
    const held = this._order().filter(x => x.readied && (!c || x.id !== c.id) && !x.reactionUsed && (x.hp || 0) > 0 && !this._incap(x));
    if (!held.length) return '';
    return held.map(x => `<div class="tv-readied"><span>⏱ <strong>${esc(x.name)}</strong> has an action readied${x.readied.target ? ' against ' + esc(x.readied.target.name) : ''}</span>
      <button class="btn small primary" data-tv="readytake" data-id="${esc(x.id)}" title="The trigger came: spend ${esc(x.name)}&rsquo;s reaction and roll for it here">Take it</button>
      <button class="btn small" data-tv="readydrop" data-id="${esc(x.id)}" title="Ignore the trigger — it keeps its reaction">Let it go</button></div>`).join('');
  },
  _readiedAct(id, take){
    const x = this._order().find(c => c.id === id); if (!x || !x.readied) return;
    this._snapshot(`${x.name} · ${take ? 'readied action' : 'let the readied action go'}`);
    const tgt = x.readied.target;
    x.readied = null;
    if (take){
      this._spend(x, 'reactionUsed');
      this._log.unshift(`<strong>${esc(x.name)}</strong> — takes its readied action (reaction)`);
      this._actAs = x.id;
      if (tgt && this._order().some(c => c.id === tgt.id)) this._armed = tgt.id;
      this._setResult(`<strong>${esc(x.name)}</strong> takes its readied action${tgt ? ' against <strong>' + esc(tgt.name) + '</strong>' : ''} — roll it below.`, true);
    } else this._log.unshift(`<strong>${esc(x.name)}</strong> lets its readied action go`);
    save(); panelDefs.combat?._render?.(); this._render();
  },
  // The creature whose turn it is: what it has moved on the map this turn,
  // and how far it may go. Null for anyone else, or with no token.
  _moveNow(c){
    if (!c || c.id !== state.activeCombatantId || typeof sktTurnMoved !== 'function') return null;
    const tok = this._tokenFor(c); if (!tok) return null;
    const B = this._bm();
    const sp = B && typeof B._tokenSpeed === 'function' ? B._tokenSpeed(tok) : null;
    return { moved: sktTurnMoved(tok) + (+c.stood || 0), budget: sktMoveBudget(sp, c), speed: sp };
  },
  // A move landed on the map: the count on the economy bar, in place.
  _syncMoved(){
    const el = this._body && this._body.querySelector('.tv-econ-move');
    const c = this._active(); const mi = this._moveNow(c);
    if (!el || !mi){ if (mi && !el) this._render(); return; }
    el.textContent = 'Moved ' + mi.moved + (mi.budget != null ? ' / ' + mi.budget : '') + ' ft';
    el.classList.toggle('over', mi.budget != null && mi.moved > mi.budget);
  },
  // Prone, on its own turn: standing up costs half its Speed (rounded down),
  // and can't be done with a Speed of 0 or without that much movement left.
  _standUp(c){
    if (!c || c.id !== state.activeCombatantId || !this._hasCond(c, 'prone')) return;
    const B = this._bm(), tok = this._tokenFor(c);
    const sp = B && typeof B._tokenSpeed === 'function' ? B._tokenSpeed(tok || { cid: c.id, isPC: c.isPC, label: c.name }) : null;
    const mi = this._moveNow(c);
    const cost = sp != null && sktRuleOn('standUp') ? Math.floor(sp / 2) : null;
    if (sp === 0 && cost != null){ this._setResult(`<strong>${esc(c.name)}</strong> can&rsquo;t stand up &mdash; its Speed is 0.`, true); this._render(); return; }
    if (mi && mi.budget != null && cost != null && mi.budget - mi.moved < cost){
      this._setResult(`<strong>${esc(c.name)}</strong> can&rsquo;t stand up &mdash; it takes ${cost} ft of movement and ${Math.max(0, mi.budget - mi.moved)} ft are left.`, true); this._render(); return;
    }
    this._snapshot(`${c.name} · stands up`);
    const i = state.combatants.indexOf(c), cond = (c.conditions || []).find(x => /^prone\b/i.test(String(x)));
    const C = panelDefs.combat;
    if (C && i >= 0 && cond) C._removeCond(i, cond);
    const live = state.combatants.find(x => x.id === c.id) || c;
    if (cost) live.stood = (+live.stood || 0) + cost;
    save();
    this._log.unshift(`<strong>${esc(c.name)}</strong> stands up${cost ? ' (' + cost + ' ft)' : ''}`);
    this._setResult(`<strong>${esc(c.name)}</strong> stands up${cost ? ` &mdash; <strong>${cost} ft</strong> of its movement` : ' &mdash; half its Speed'}.`, true);
    this._render();
  },
  // `who`: the creature taking it (Cunning Action used for whoever it is),
  // else the one whose turn it is.
  _takeStandardAction(name, who){
    const c = who || this._active(); if (!c) return;
    if (name === 'Hide') return this._hide(c);
    if (name === 'Escape') return this._escape(c);
    if (name === 'Grapple') return this._grapple(c, 'grapple');
    if (name === 'Shove prone') return this._grapple(c, 'prone');
    if (name === 'Shove away') return this._grapple(c, 'push');
    this._snapshot(`${c.name} · ${name}`);
    const asBonus = this._spendStd(c, name);
    if (name === 'Dash'){
      // "Extra movement for the current turn … equal to your Speed": the
      // map's ruler counts against the doubled figure from here on.
      c.dashes = (c.dashes || 0) + 1;
      const mi = this._moveNow(c);
      this._setResult(`<strong>${esc(c.name)}</strong> takes the <strong>Dash</strong> action —
        extra movement equal to its Speed this turn${mi && mi.budget != null ? `: <strong>${mi.budget} ft</strong> in all${mi.moved ? `, ${mi.moved} ft used` : ''}` : ''}.`, true);
    } else if (name === 'Dodge'){
      c.dodging = true;
      this._setResult(`<strong>${esc(c.name)}</strong> takes the <strong>Dodge</strong> action —
        attacks against them have disadvantage until the start of their next turn.`, true);
    } else if (name === 'Disengage'){
      c.disengaged = true;
      this._setResult(`<strong>${esc(c.name)}</strong> takes the <strong>Disengage</strong> action —
        their movement provokes no opportunity attacks for the rest of the turn.`, true);
    } else if (name === 'Ready'){
      // "You take the Ready action on your turn … When the trigger occurs,
      // you can either take your reaction right after the trigger finishes or
      // ignore the trigger." Held until the start of its next turn; aimed at
      // the creature picked on the right, if one is.
      const t = this._order().find(x => x.id === this._armed && x.id !== c.id);
      c.readied = { round: state.combatRound || 1, target: t ? { id: t.id, name: t.name } : null };
      this._setResult(`<strong>${esc(c.name)}</strong> takes the <strong>Ready</strong> action${t ? ` — against <strong>${esc(t.name)}</strong>` : ''}.
        When the trigger comes, on anyone&rsquo;s turn, <em>Take it</em> above the actions spends its reaction and rolls for it
        <span class="dim">(one attack, not its Multiattack; a readied spell is cast now and held with concentration)</span>.
        It lapses at the start of its next turn.`, true);
    } else if (name === 'Help'){
      // "The first attack roll your ally makes against the target before the
      // start of your next turn has advantage" (2024: the next by any ally).
      // The target is the one picked on the right; without one it is a Help
      // with an ability check, or one the DM tracks.
      const t = this._order().find(x => x.id === this._armed && x.id !== c.id);
      c.helping = t ? { target: t.id, name: t.name } : null;
      this._setResult(t
        ? `<strong>${esc(c.name)}</strong> takes the <strong>Help</strong> action — the next attack roll an ally makes against <strong>${esc(t.name)}</strong> has advantage, until the start of ${esc(c.name)}'s next turn.`
        : `<strong>${esc(c.name)}</strong> takes the <strong>Help</strong> action. <span class="dim">(Pick the enemy on the right first and the panel gives the next ally's attack its advantage.)</span>`, true);
    } else {
      this._setResult(`<strong>${esc(c.name)}</strong> takes the <strong>${esc(name)}</strong> action.`, true);
    }
    this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(name)}${asBonus ? ' (bonus action)' : ''}`);
    save(); panelDefs.combat?._render?.(); this._render();
  },

  // The Hide action: a Stealth check against DC 15 (2024), or the best
  // passive Perception among the enemies who could spot it (2014). A
  // monster's is rolled with its own Stealth; a character's is the player's
  // total, typed in, or rolled here with what their sheet says applies.
  async _hide(c, typed){
    const p = c.isPC ? this._partyOf(c) : null;
    const ed = p ? ((p.build && p.build.edition) || p.rules || '2024') : ((state.settings && state.settings.builderEdition) || '2024');
    let dc = 15, dcWhy = 'DC 15';
    if (ed === '2014'){
      const best = this._order().filter(o => this._sideOf(o) !== this._sideOf(c) && (o.hp || 0) > 0 && !this._incap(o))
        .map(o => ({ name: o.name, pp: this._passivePerception(o) })).filter(x => x.pp != null)
        .sort((a, b) => b.pp - a.pp)[0];
      if (best){ dc = best.pp; dcWhy = best.name + '’s passive Perception ' + best.pp; } else { dc = null; dcWhy = ''; }
    }
    const bonus = this._stealthBonus(c);
    const sg = n => (n < 0 ? '−' : '+') + Math.abs(n);
    let total = typeof typed === 'number' ? typed : null;
    if (total == null && c.isPC && typeof showConfirm === 'function' && typed !== 'roll'){
      const v = await showConfirm(c.name + ' hides. ' + (dcWhy ? 'Stealth against ' + dcWhy + '.' : 'Stealth, against whoever is looking.'),
        { title: 'Hide', confirmLabel: 'Hide', input: { label: 'Their Stealth total (blank: roll ' + sg(bonus) + ')', min: -10, max: 60 } });
      if (v === false) return;
      if (typeof v === 'number') total = v;
    }
    this._snapshot(`${c.name} · Hide`);
    const asBonus = this._spendStd(c, 'Hide');
    let detail = '';
    if (total == null){
      // Poisoned, frightened, exhausted, loud armour: what the rules add to the check.
      const fx = p && typeof csRollEffects === 'function' ? csRollEffects(p, 'check:stealth')
        : { adv: [], dis: ['poisoned', 'frightened', 'haunted', 'scalded'].filter(n => this._hasCond(c, n)), bonus: 0 };
      const mode = fx.adv.length && !fx.dis.length ? 1 : fx.dis.length && !fx.adv.length ? -1 : 0;
      const a = sktD20Lucky(c, n => this._d(n)), b = mode ? sktD20Lucky(c, n => this._d(n)) : null;
      const rolled = b == null ? a : mode > 0 ? Math.max(a, b) : Math.min(a, b), nat = this._reliable(c, 'stealth', rolled);
      total = nat + bonus + (fx.bonus || 0);
      detail = 'd20 ' + (b == null ? a : a + '/' + b) + (nat !== rolled ? ' → 10 (Reliable Talent)' : '') + ' ' + sg(bonus) + (fx.bonus ? ' ' + sg(fx.bonus) : '')
        + (mode ? ' (' + (mode > 0 ? 'advantage: ' + fx.adv.join(', ') : 'disadvantage: ' + fx.dis.join(', ')) + ')' : '');
    }
    const made = dc == null || total >= dc;
    if (made) c.hidden = { total, dc };
    this._setResult(`<strong>${esc(c.name)}</strong> tries to <strong>Hide</strong> — Stealth <strong>${total}</strong>`
      + (detail ? ` <span class="dim">(${esc(detail)})</span>` : '')
      + (dcWhy ? ` vs ${esc(dcWhy)}` : '') + ' — '
      + (made ? 'hidden: its attacks have advantage and attacks against it disadvantage, until it attacks or is found.' : 'not hidden.'), true);
    this._log.unshift(`<strong>${esc(c.name)}</strong> — Hide${asBonus ? ' (bonus action)' : ''}: Stealth ${total}${dc != null ? ' vs ' + dc : ''}, ${made ? 'hidden' : 'seen'}`);
    save(); panelDefs.combat?._render?.(); this._render();
    return made;
  },
  // Nimble Escape ("takes the Disengage or Hide action"), Cunning Action
  // (Dash, Disengage, Hide): once the action is gone, the bonus action pays.
  // → true when it was the bonus action.
  _spendStd(c, name){
    // (taken through Cunning Action's own button: the Bonus Action, whatever the Action's state)
    if (this._forceBonus && !c.bonusUsed){ this._spend(c, 'bonusUsed'); return true; }
    if (c.actionUsed && !c.bonusUsed && this._bonusStd(c).includes(name)){ this._spend(c, 'bonusUsed'); return true; }
    this._spend(c, 'actionUsed'); return false;
  },
  _bonusStd(c){
    const STD = ['Dash', 'Disengage', 'Dodge', 'Hide'], out = new Set();
    if (c.isPC){
      const fl = (((this._partyOf(c) || {}).sheet) || {}).featureList || [];
      if (fl.some(f => f.name === 'Cunning Action' && !f.info)) ['Dash', 'Disengage', 'Hide'].forEach(n => out.add(n));
      // A 2024 monk's Focus: Patient Defense and Step of the Wind without a
      // Focus Point are Disengage and Dash as a Bonus Action.
      if (this._edOf(c) !== '2014' && fl.some(f => /^Monk.s Focus$/.test(f.name) && !f.info)) ['Dash', 'Disengage'].forEach(n => out.add(n));
      // Any feature that says so, as a monster's trait is read below: a
      // goblin's Nimble Escape, "take the Disengage or Hide action as a bonus
      // action" — William's Disengage spent nothing after his Attack.
      fl.forEach(f => { if (!f || f.info) return;
        const m = /\btake the ([^.]*?) action as a bonus action/i.exec(String(f.text || ''));
        if (m) STD.filter(n => new RegExp('\\b' + n + '\\b').test(m[1])).forEach(n => out.add(n)); });
      return [...out];
    }
    const raw = (this._entryOf(c) || {})._raw;
    const said = t => STD.filter(n => new RegExp('\\b' + n + '\\b').test(t));
    // a trait: "can take the Disengage or Hide action as a bonus action"
    this._rawList(raw, ['special_abilities', 'trait']).forEach(t => {
      const m = /\btake the ([^.]*?) action as a bonus action/i.exec(t.text); if (m) said(m[1]).forEach(n => out.add(n)); });
    // a bonus action (2024): "The goblin takes the Disengage or Hide action."
    // ("takes": a Battle Command lets an ALLY "take the Dodge or Hide action")
    this._bonusActionsFor(c).forEach(t => {
      const m = /\btakes the ([^.]*?) action\b/i.exec(t.text); if (m) said(m[1]).forEach(n => out.add(n)); });
    return [...out];
  },
  // ─── What a hit inflicts ──────────────────────────────────────────────────
  // A wolf's bite knocks prone on a failed save, a constrictor grapples: the
  // hit applied its damage and that was all. Each such hit leaves a line here
  // until it is answered — roll the save (with the target's conditions,
  // through combat.rollSave), take a save rolled at the table, or apply a
  // condition that needs none — or until the turn moves on.
  // What it does, in a word or three: "prone", "max HP −7".
  // Putting out what burns it, on its own turn, with its action: 2024's
  // Burning by dropping prone and rolling ('roll'), alchemist's fire with a
  // DC 10 Dexterity check ('check': a character's total is the player's,
  // typed, or rolled here), anything else outright ('act': doused, scraped off).
  async _putOut(c, key, how, typed){
    const C = panelDefs.combat, d = c && c.ongoing && c.ongoing[key];
    if (!d || !C) return false;
    let made = true, said = '';
    if (how === 'check' && d.check){
      const ab = d.check.ab, AB = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
      let total = typeof typed === 'number' ? typed : null, detail = '';
      if (total == null && c.isPC && typeof showConfirm === 'function' && typed !== 'roll'){
        const v = await showConfirm(c.name + (d.attach ? ' tries to pull ' + d.by + ' off' : ' tries to put out the fire') + ': a DC ' + d.check.dc + ' ' + AB[ab] + ' check.', { title: d.attach ? 'Detach' : 'Put out', confirmLabel: 'Check',
          input: { label: 'Their check total (blank: roll it)', min: -10, max: 60 } });
        if (v === false) return false;
        if (typeof v === 'number') total = v;
      }
      this._snapshot(`${c.name} · ${d.attach ? 'Detach' : 'Put out'}`);
      if (total == null){ const r = this._rollCheck(c, AB[ab].toLowerCase(), this._skillBonus(c, '', ab)); total = r.total; detail = r.detail; }
      made = total >= d.check.dc;
      said = `${AB[ab]} check ${total}${detail ? ' (' + detail + ')' : ''} vs DC ${d.check.dc}`;
    } else this._snapshot(`${c.name} · ${how === 'roll' ? 'Drop and roll' : d.attach ? 'Detach' : 'Put out'}`);
    this._spend(c, 'actionUsed');
    if (how === 'roll'){
      const lc = k => String(k).toLowerCase();
      if (!(c.conditions || []).some(k => lc(k) === 'prone') && !(typeof C._condImmune === 'function' && C._condImmune(c, 'prone'))) c.conditions = (c.conditions || []).concat('Prone');
    }
    if (made) C._endOngoing(c, key, d.attach ? 'pulled off' : how === 'roll' ? 'dropped and rolled' : how === 'check' ? 'put out' : d.key === 'covered' ? 'scraped off' : 'put out');
    const txt = d.attach ? `<strong>${esc(c.name)}</strong> tries to pull ${esc(d.by)} off${said ? ' — ' + esc(said) : ''} — ${made ? 'detached' : 'still attached'}`
      : `<strong>${esc(c.name)}</strong> ${how === 'roll' ? 'drops prone and rolls' : d.key === 'covered' ? 'scrapes it off' : 'tries to put out the fire'}${said ? ' — ' + esc(said) : ''} — ${made ? 'no longer ' + esc(d.label) : 'still ' + esc(d.label)}`;
    this._setResult(txt, true); this._log.unshift(txt);
    save(); C._render?.(); if (c.isPC) panelDefs.party?._render?.(); this._render();
    return made;
  },
  // Out of what engulfed it, on its own turn: a gelatinous cube's "by taking
  // an action to make a DC 12 Strength check" (a character's total is the
  // player's, typed, or rolled here), a mud hulk's or a groff's save repeated
  // at the end of its turns, a dream eater's at the start (rolled, or typed).
  async _escapeEngulf(c, typed){
    const C = panelDefs.combat, sb = c && c.swallowedBy, e = sb && sb.escape;
    if (!e || !C) return false;
    const AB = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
    let total = typeof typed === 'number' ? typed : null, detail = '';
    if (total == null && c.isPC && typeof showConfirm === 'function' && typed !== 'roll'){
      const v = await showConfirm(c.name + ' tries to escape ' + sb.name + ': a DC ' + e.dc + ' ' + AB[e.ab] + (e.how === 'check' ? ' check (its action).' : ' saving throw.'), { title: 'Escape', confirmLabel: e.how === 'check' ? 'Check' : 'Save',
        input: { label: 'Their ' + (e.how === 'check' ? 'check' : 'save') + ' total (blank: roll it)', min: -10, max: 60 } });
      if (v === false) return false;
      if (typeof v === 'number') total = v;
    }
    this._snapshot(`${c.name} · Escape`);
    if (total == null){
      const r = e.how === 'check' ? this._rollCheck(c, AB[e.ab].toLowerCase(), this._skillBonus(c, '', e.ab)) : C.rollSave(c, e.ab, e.dc);
      total = r.total; detail = r.detail || '';
    }
    if (e.how === 'check') this._spend(c, 'actionUsed');
    const made = total != null && total >= e.dc;
    if (made) C._unswallow(c, 'escaped');
    const txt = `<strong>${esc(c.name)}</strong> tries to escape ${esc(sb.name)} — ${esc(AB[e.ab])} ${e.how === 'check' ? 'check' : 'save'} ${total == null ? 'fails' : total}${detail ? ' (' + esc(detail) + ')' : ''} vs DC ${e.dc} — ${made ? 'out' : 'still ' + esc(sb.verb)}`;
    this._setResult(txt, true); this._log.unshift(txt);
    save(); C._render?.(); if (c.isPC) panelDefs.party?._render?.(); this._render();
    return made;
  },
  // Letting go, on its own turn: "can detach itself by spending 5 feet of its movement".
  _selfDetach(c){
    const C = panelDefs.combat;
    if (!c || !c.attachedTo || !C) return;
    this._snapshot(`${c.name} · Detach`);
    const was = c.attachedTo.name;
    c.stood = (+c.stood || 0) + 5;   // (counted with what it moved, like standing up)
    C._detach(c, 'let go');
    const txt = `<strong>${esc(c.name)}</strong> detaches from ${esc(was)} — 5 ft of its movement`;
    this._setResult(txt, true); this._log.unshift(txt);
    save(); C._render?.(); this._render();
  },
  // What a creature has swallowed, still inside it (not out of a corpse).
  _swallowedIn(c){
    return !c ? [] : (state.combatants || []).filter(o => o && o.swallowedBy && o.swallowedBy.id === c.id && !o.swallowedBy.dead);
  },
  _ohWhat(oh){
    if (oh.score) return SKT_SCORE_NAME[oh.score.ab] + ' −' + (oh.amt != null ? oh.amt : oh.score.dice);
    if (oh.drain) return 'max HP ' + (oh.amt != null ? '−' + oh.amt : 'down by the ' + (oh.drain.type ? oh.drain.type + ' ' : '') + 'damage');
    // Forced movement (Thunderous Smite, Pushing Attack, an Open Hand push):
    // the token moved on the map. It was only said.
    if (oh.swallow) return oh.swallow.verb || 'swallowed';
    // ("disadvantage on INT saves": the ability as it's written)
    const cd = String(oh.cond || '').replace(/^[A-Z][a-z]/, w => w.toLowerCase()).replace(/^(?!disadvantage on )(.*)$/, w => w.toLowerCase()), pu = oh.push ? (oh.push < 0 ? 'pulled ' + (oh.push === -999 ? 'beside it' : 'up to ' + -oh.push + ' ft closer') : 'pushed ' + oh.push + ' ft away') : '';
    const og = oh.ongoing ? oh.ongoing.label : '', at = oh.attach ? 'latched on' : '';
    return [pu, cd, og, at].filter(Boolean).join(' and ');
  },
  _onHitText(oh){
    return (oh.dc ? 'DC ' + oh.dc + ' ' + oh.ability + ' save or ' : '') + this._ohWhat(oh)
      + (oh.drain ? ' (until a long rest; at 0, it dies)' : oh.score ? ' (' + (/d/.test(oh.score.dice) ? oh.score.dice + '; ' : '') + 'until a short or long rest; at 0, it dies)' : '')
      + (oh.escape ? ' (escape DC ' + oh.escape + ')' : '')
      + (oh.also ? (oh.alsoTimed ? ' and ' + oh.also.toLowerCase() : ', and ' + oh.also.toLowerCase() + ' while it lasts') : '')
      + (oh.dur ? (oh.dur.kind === 'rounds' ? ' for ' + oh.dur.left + ' rounds'
          : ' until the ' + (oh.dur.kind === 'end-next' ? 'end' : 'start') + ' of ' + (oh.dur.by ? oh.dur.byName + '’s' : 'its') + ' next turn') : '')
      + (oh.repeat ? ' (save again at the end of each of its turns)' : '')
      + (oh.onSave ? '; on a success, ' + oh.onSave : '')
      + (oh.when ? ' — if ' + oh.when : '');
  },
  _turnKey(){ return String(state.activeCombatantId) + '#' + (state.combatRound || 0); },
  // What the hit's "If …" asks of the target, settled where it can be: "the
  // target is a Large or smaller creature" (a hill giant's club — 250 attacks
  // say a size), "the target is the incarnation's size or smaller", "a
  // creature other than an elf or undead" (a ghoul's claws). A storm giant
  // was offered Prone from a hill giant, and an elf the ghoul's paralysis.
  //   → { ok:false, why } or { ok:true, when: what's left for the DM ('') }
  _ohWhen(when, t, srcId, charged){
    if (!when) return { ok: true, when: '' };
    const SZ = { tiny: 0, small: 1, medium: 2, large: 3, huge: 4, gargantuan: 5 };
    const kinds = () => {
      if (t.isPC){ const p = (state.party || []).find(x => x && x.id === t.id) || {}; return ('humanoid ' + (p.race || (p.sheet || {}).race || '')).toLowerCase(); }
      const ty = ((this._entryOf(t) || {})._raw || {}).type;
      return String((ty && (ty.type ? ty.type + ' ' + JSON.stringify(ty.tags || '') : ty)) || '').toLowerCase();
    };
    const left = [];
    for (const cl of String(when).split(/\s+and\s+/)){
      let m;
      if ((m = /^(?:the )?target is (?:a |an )?(tiny|small|medium|large|huge|gargantuan) or smaller(?: creature)?$/i.exec(cl))){
        if (sktSizeRank(t) > SZ[m[1].toLowerCase()]) return { ok: false, why: 'too big (only ' + m[1].toLowerCase() + ' or smaller)' };
        continue;
      }
      if (/^the target is (?:the )?[^,]*?['’]s size or smaller$/i.test(cl)){
        const s = this._order().find(x => x.id === srcId);
        if (s && sktSizeRank(t) > sktSizeRank(s)) return { ok: false, why: 'bigger than ' + s.name };
        if (s) continue;
      }
      if ((m = /^the target (?:is a creature other than an? |isn['’]t an? )([a-z]+)(?: or (?:an? )?([a-z]+))?$/i.exec(cl))){
        const k = kinds(), w = [m[1], m[2]].filter(Boolean).find(w => new RegExp('(?<!half-)\\b' + w.toLowerCase() + '\\b').test(k));
        if (w) return { ok: false, why: 'not on ' + (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w.toLowerCase() };
        continue;
      }
      if (/^the target is a creature$/i.test(cl)) continue;
      // "the ox moved at least 20 feet straight toward the target immediately
      // before the hit": settled by its Charge, still asked without it.
      if (charged && /\bmoved (?:at least )?\d+\+? (?:feet|ft\.?) straight towards?\b/i.test(cl)) continue;
      left.push(cl);
    }
    return { ok: true, when: left.join(' and ') };
  },
  _queueOnHit(o){
    const oh0 = o.onHit, t = this._order().find(x => x.id === o.target.id);
    if (!oh0 || !t || (t.hp || 0) <= 0) return;
    const name = o.attacker + '’s ' + o.label;
    const g = this._ohWhen(oh0.when, t, o.attackerId, !!o.charge);
    if (!g.ok){ this._log.unshift(`<strong>${esc(t.name)}</strong>: ${esc(name)} ${esc(this._ohWhat(oh0))} doesn’t apply — ${esc(g.why)}`); return; }
    const oh = g.when === (oh0.when || '') ? oh0 : Object.assign({}, oh0, { when: g.when || undefined });
    if (oh.score){
      if (oh.score.type && !((this._lastDmgByType || {})[oh.score.type] > 0)) return;   // ("Unless the target is immune to necrotic damage")
      const n = /d/.test(oh.score.dice) ? this._roll(oh.score.dice).total : +oh.score.dice;
      (this._onHits = (this._onHits || []).filter(x => x.turn === this._turnKey())).push(Object.assign({
        turn: this._turnKey(), srcId: o.attackerId, srcName: o.attacker, tgtId: t.id, tgtName: t.name, name }, oh, { amt: n }));
      return;
    }
    if (oh.drain){
      const by = this._lastDmgByType || {};
      const amt = oh.drain.type ? (by[oh.drain.type] || 0) : (this._lastDmgTaken || 0);
      if (amt <= 0) return;
      (this._onHits = (this._onHits || []).filter(x => x.turn === this._turnKey())).push(Object.assign({
        turn: this._turnKey(), srcId: o.attackerId, srcName: o.attacker, tgtId: t.id, tgtName: t.name, name }, oh, { amt }));
      return;
    }
    // (not a swallow: a toad's grapple already restrains what it swallows)
    if (!oh.cond && oh.ongoing && t.ongoing && t.ongoing[oh.ongoing.key]) return;
    if (!oh.cond && !oh.ongoing && oh.attach && t.ongoing && t.ongoing['att:' + o.attackerId]) return;
    if (oh.cond && !oh.push && !(oh.swallow && !(t.swallowedBy && t.swallowedBy.id === o.attackerId)) && this._hasCond(t, oh.cond.toLowerCase()) && (!oh.also || this._hasCond(t, oh.also.toLowerCase()))) return;
    // Immune to it: said, not offered.
    if (!t.isPC && oh.cond && !oh.push){
      const ci = JSON.stringify(((this._entryOf(t) || {})._raw || {}).condition_immunities || '').toLowerCase();
      if (ci.includes(oh.cond.toLowerCase())){ this._log.unshift(`<strong>${esc(t.name)}</strong> is immune to ${esc(oh.cond.toLowerCase())} (${esc(name)})`); return; }
    }
    (this._onHits = (this._onHits || []).filter(x => x.turn === this._turnKey())).push(Object.assign({
      turn: this._turnKey(), srcId: o.attackerId, srcName: o.attacker, tgtId: t.id, tgtName: t.name, name }, oh,
      // "until the end of the mummy's next turn": timed on the attacker's turns.
      oh.dur && oh.dur.src ? { dur: { kind: oh.dur.kind, by: o.attackerId, byName: o.attacker } } : {}));
  },
  // ─── An aura at the turn's edge ───────────────────────────────────────────
  // A balor's Fire Aura (3d6 fire to each creature within 5 ft at the start
  // of its turn), a rot troll's at the end, a warlock's Whispering Aura (a
  // save): a line on its turn, the creatures within reach on the map already
  // ticked (only the other side's for "of its choice"), each one a click to
  // change. Apply rolls the damage once for all of them; a save opens the
  // area-save dialog with them in it. It was only read.
  _aurasFor(c){
    if (!c || c.isPC || typeof sktAurasOf !== 'function') return [];
    const C = panelDefs.combat, e = C && typeof C.statBlockFor === 'function' ? C.statBlockFor(c) : null;
    return e && e._raw ? sktAurasOf(e._raw) : [];
  },
  // …and a burst as it dies (a mephit's, a magmin's Death Burst; a bozak
  // draconian's Death Throes): a line once it is down, centred where it fell.
  _deathBurstsFor(c){
    if (!c || c.isPC || typeof sktDeathBurstsOf !== 'function') return [];
    const C = panelDefs.combat, e = C && typeof C.statBlockFor === 'function' ? C.statBlockFor(c) : null;
    return e && e._raw ? sktDeathBurstsOf(e._raw) : [];
  },
  // …and what reaches whoever starts its turn near it (a troglodyte's
  // Stench, a Fear Aura, a fury's cold): a line on that one's turn, when the
  // map puts it within reach.
  _nearAurasFor(c){
    if (!c || c.isPC || typeof sktNearAurasOf !== 'function') return [];
    const C = panelDefs.combat, e = C && typeof C.statBlockFor === 'function' ? C.statBlockFor(c) : null;
    return e && e._raw ? sktNearAurasOf(e._raw) : [];
  },
  // (a success's "immune to the stench of all troglodytes for 1 hour": kept
  // on the one who saved, by the kind of creature, until that round)
  _auraSafeKey(src, a){ const C = panelDefs.combat, e = C && typeof C.statBlockFor === 'function' ? C.statBlockFor(src) : null; return ((e && e.name) || src.name) + '|' + a.name; },
  // Every line to answer now: the active monster's turn-edge auras, and the
  // death burst of each one down. `tag` is what marks it answered.
  _auraEntries(c){
    const out = [];
    if (c && !c.isPC) this._aurasFor(c).forEach(a => out.push({ src: c, a, tag: this._turnKey() }));
    if (c && (c.hp || 0) > 0) this._order().forEach(x => {
      if (x.id === c.id || x.isPC || (x.hp || 0) <= 0) return;
      this._nearAurasFor(x).forEach(a => {
        if (a.hostile && this._sideOf(x) === this._sideOf(c)) return;
        if (a.ifAble && this._incap(x)) return;
        if ((+((c.auraSafe || {})[this._auraSafeKey(x, a)]) || 0) > (state.combatRound || 0)) return;
        const f = this._ftBetween(x, c); if (f == null || f > a.ft) return;
        out.push({ src: x, a, tag: this._turnKey(), near: c });
      });
    });
    this._order().forEach(x => { if (!x.isPC && (x.hp || 0) <= 0) this._deathBurstsFor(x).forEach(a => out.push({ src: x, a, tag: 'dead' })); });
    return out.filter(e => (e.src.auraDone || {})[e.a.name] !== e.tag);
  },
  _auraKey(e){ return e.tag + '|' + e.src.id + '|' + e.a.name; },
  // (as the map stands now — an end-of-turn aura after everyone has moved —
  // until a click makes it the DM's own list)
  _auraPicks(e){
    const k = this._auraKey(e), c = e.src, a = e.a;
    if (this._auraPick && this._auraPick[k]) return this._auraPick[k];
    if (e.near) return [String(e.near.id)];
    return this._order().filter(x => x.id !== c.id && (x.hp || 0) > 0
      && (!a.choice || !!x.isPC !== !!c.isPC)
      && (f => f != null && f <= a.ft)(this._ftBetween(c, x))).map(x => String(x.id));
  },
  _renderAuras(c){
    const list = this._auraEntries(c);
    if (!list.length) return '';
    return list.map((e, i) => {
      const a = e.a, src = e.src, pick = this._auraPicks(e);
      const who = e.near ? [e.near] : this._order().filter(x => x.id !== src.id && (x.hp || 0) > 0);
      const hurt = [a.dice ? a.dice + ' ' + a.type : '', a.cond ? a.cond.toLowerCase() : ''].filter(Boolean).join(' and ');
      const what = (a.dc ? 'DC ' + a.dc + ' ' + a.ability + ' save or ' : '') + hurt + (a.dc && a.half ? ' (half on a success)' : '');
      const when = e.near ? esc(src.name) + ', ' + esc(e.near.name) + ' starts its turn within ' + a.ft + ' ft' : a.at === 'death' ? esc(src.name) + ' is down' : (a.at === 'start' ? 'start' : 'end') + ' of its turn';
      const durTxt = a.dur ? (a.dur.kind === 'rounds' ? ' for ' + (a.dur.left >= 10 && a.dur.left % 10 === 0 ? a.dur.left / 10 + ' minute' + (a.dur.left > 10 ? 's' : '') : a.dur.left + ' rounds') : ' until the ' + a.dur.kind.replace('-next', '') + ' of its next turn') + (a.repeat ? ', a save again at the end of each of its turns' : '') : a.repeat ? ', a save again at the end of each of its turns' : '';
      const safeTxt = a.safe ? '; a success is safe from it for ' + (a.safe >= 600 ? a.safe / 600 + ' hour' + (a.safe > 600 ? 's' : '') : a.safe / 10 + ' minute' + (a.safe > 10 ? 's' : '')) : '';
      return `<div class="tv-onhit tv-aura"><span class="tv-onhit-l"><b>${esc(a.name)}</b> (${when}): ${esc(what)}${e.near ? esc(durTxt + safeTxt) : ' to each creature' + (a.choice ? ' of its choice' : '') + ' within ' + a.ft + ' ft'}${a.note ? ' — ' + esc(a.note) : ''}</span>
        ${who.map(x => `<button class="btn small ${pick.includes(String(x.id)) ? 'primary' : ''}" data-tv="aurapick" data-i="${i}" data-id="${esc(x.id)}" aria-pressed="${pick.includes(String(x.id))}">${esc(x.name)}</button>`).join('')}
        ${a.dc ? `<button class="btn" data-tv="aurago" data-i="${i}" ${pick.length ? '' : 'disabled'} title="Roll each one's ${esc(a.ability)} save">Roll saves</button>`
               : `<button class="btn" data-tv="aurago" data-i="${i}" ${pick.length ? '' : 'disabled'} title="Roll ${esc(a.dice)} once and apply it to each one ticked">Apply ${esc(a.dice)} ${esc(a.type)}</button>`}
        <button class="tv-manual-x" data-tv="aurax" data-i="${i}" title="It doesn&rsquo;t apply" aria-label="Dismiss">✕</button></div>`;
    }).join('');
  },
  _auraAct(kind, i, id){
    const e = this._auraEntries(this._active())[i]; if (!e) return;
    const a = e.a, c = e.src, pick = this._auraPicks(e);
    if (kind === 'pick'){ const p = pick.slice(), j = p.indexOf(id); if (j >= 0) p.splice(j, 1); else p.push(id); this._auraPick = { [this._auraKey(e)]: p }; this._render(); return; }
    const done = () => { c.auraDone = Object.assign({}, c.auraDone, { [a.name]: e.tag }); };
    if (kind === 'x'){ done(); save(); this._render(); return; }
    const tg = pick.map(x => this._order().find(y => String(y.id) === x)).filter(Boolean);
    if (!tg.length) return;
    const C = panelDefs.combat;
    if (a.dc){
      done(); save(); this._render();
      if (C && typeof C.openAreaSave === 'function') C.openAreaSave({ name: c.name + ' · ' + a.name, ab: a.ability, dc: a.dc, parts: a.dice ? [{ dice: a.dice, type: a.type }] : [], half: !!a.half,
        cond: a.cond ? Object.assign({ cond: a.cond }, a.dur ? { dur: a.dur } : {}, a.repeat ? { repeat: true } : {}) : undefined, targets: tg.map(x => x.id), exclude: c.id,
        onApplied: a.safe ? rolled => { const key = this._auraSafeKey(c, a), until = (state.combatRound || 0) + a.safe;
          ((rolled && rolled.rows) || []).filter(r => r && r.passed).forEach(r => { const x = state.combatants.find(y => y.id === r.id); if (x) x.auraSafe = Object.assign({}, x.auraSafe, { [key]: until }); });
          save(); this._render(); } : undefined });
      return;
    }
    if (!a.dice) return;
    this._snapshot(c.name + ' · ' + a.name);
    done();
    const r = this._roll(a.dice), lines = [];
    tg.forEach(x => { this._applyDamage(x, [{ amt: r.total, type: a.type }], false, false); lines.push(esc(x.name) + ' ' + this._lastDmgTaken + ((this._lastDmgNotes || []).length ? ' (' + esc(this._lastDmgNotes.join(', ')) + ')' : '')); });
    const txt = `<strong>${esc(c.name)}</strong> — ${esc(a.name)}: ${r.total} ${esc(a.type)} <span class="dim">(${esc(a.dice)}: ${esc(r.detail)})</span> · ${lines.join(' · ')}`;
    this._setResult(txt, true); this._log.unshift(txt);
    save(); panelDefs.combat?._render?.(); this._render();
  },
  _renderOnHits(){
    const list = (this._onHits || []).filter(x => x.turn === this._turnKey() && this._order().some(c => c.id === x.tgtId));
    if (!list.length) return '';
    return list.map(x => {
      const i = this._onHits.indexOf(x);
      // A character rolled and failed, with a die left that might turn it.
      if (x.rolled){
        const t = this._order().find(c => c.id === x.tgtId), C = panelDefs.combat;
        return `<div class="tv-onhit tv-ohres"><span class="tv-onhit-l"><b>${esc(x.tgtName)}</b> failed the ${esc(x.ability)} save — ${x.rolled.total} vs DC ${x.dc} (${esc(x.name)}: ${esc(this._ohWhat(x))}). Still:</span>`
          + (C && t ? C._rescueButtons(t, x.rolled, x.ability, x.dc, 'data-tv="ohres" data-i="' + i + '"') : '')
          + `<button class="btn" data-tv="ohfail" data-i="${i}" title="It fails: ${esc(this._ohWhat(x))}">Failed</button>
        <button class="tv-manual-x" data-tv="ohx" data-i="${i}" title="It doesn&rsquo;t apply" aria-label="Dismiss">✕</button></div>`;
      }
      return `<div class="tv-onhit"><span class="tv-onhit-l"><b>${esc(x.name)}</b> hit <b>${esc(x.tgtName)}</b>: ${esc(this._onHitText(x))}</span>
        ${x.dc ? `<button class="btn" data-tv="ohroll" data-i="${i}" title="Roll ${esc(x.tgtName)}&rsquo;s ${esc(x.ability)} save here, with their conditions">Roll save</button>
                  <button class="btn" data-tv="ohfail" data-i="${i}" title="Rolled at the table and failed: ${esc(this._ohWhat(x))}">Failed</button>`
               : `<button class="btn" data-tv="ohfail" data-i="${i}" title="${esc(x.tgtName)}: ${esc(this._ohWhat(x))}${x.when ? ' (if ' + esc(x.when) + ')' : ''}">Apply ${esc(x.score ? SKT_SCORE_NAME[x.score.ab] : this._ohWhat(x))}</button>${x.score ? ` − <input type="number" min="1" class="tv-ohamt" data-ohamt="${i}" value="${x.amt}" aria-label="How much, or your own ${esc(x.score.dice)}" title="Rolled ${esc(x.score.dice)} here: type over it with your own roll">` : ''}`}
        <button class="tv-manual-x" data-tv="ohx" data-i="${i}" title="It doesn&rsquo;t apply" aria-label="Dismiss">✕</button></div>`;
    }).join('');
  },
  _onHitAct(kind, i, key){
    const x = (this._onHits || [])[i]; if (!x) return;
    if (x.score){ const el = this._body && this._body.querySelector('[data-ohamt="' + i + '"]'), v = el ? parseInt(el.value, 10) : NaN; if (v >= 1) x.amt = Math.min(30, v); }
    this._onHits.splice(i, 1);
    const t = this._order().find(c => c.id === x.tgtId);
    if (kind === 'x' || !t){ this._render(); return; }
    // (tot: the save's total, when it was rolled here — failing by 5 or more can add more)
    let fail = true, why = 'failed at the table', snapped = false, tot = null;
    const C = panelDefs.combat;
    // Undo puts the line back to answer: the snapshot is taken with it in.
    const snap = label => { this._onHits.splice(i, 0, x); this._snapshot(label); this._onHits.splice(i, 1); snapped = true; };
    if (kind === 'res'){
      if (!x.rolled || !C){ this._onHits.splice(i, 0, x); this._render(); return; }
      snap(`${t.name} · ${key}`);
      const line = C._rollRescue(t, x.rolled, x.ability, x.dc, key);
      if (!line){ this._onHits.splice(i, 0, x); this._render(); return; }
      C._spendRescues(t, x.rolled);
      panelDefs.party?._render?.();
      if (!x.rolled.passed){
        this._onHits.splice(i, 0, x);
        const txt = `<strong>${esc(t.name)}</strong> — ${esc(line)} <span class="dim">· ${esc(x.name)}</span>`;
        this._setResult(txt, true); this._log.unshift(txt);
        save(); this._render(); return;
      }
      fail = false; why = key === 'lr' ? 'Legendary Resistance (' + x.ability + ' ' + x.rolled.total + ' vs DC ' + x.dc + ')' : x.ability + ' save ' + x.rolled.detail.split(' · ').pop() + ' vs DC ' + x.dc;
    } else if (kind === 'roll'){
      const sv = C && typeof C.rollSave === 'function' ? C.rollSave(t, x.ability, x.dc, { cond: x.cond }) : null;
      if (!sv){ this._render(); return; }
      fail = !sv.passed; tot = sv.auto ? null : sv.total;
      why = x.ability + ' save ' + (sv.auto ? sv.detail : sv.total + ' vs DC ' + x.dc + ' (' + sv.detail + ')');
      // A character's failure that a die might still turn: asked first.
      const row = { total: sv.auto ? null : sv.total, nat: sv.nat, passed: sv.passed, detail: sv.detail, used: [], cond: x.cond };
      if (fail && typeof C._saveRescues === 'function' && C._saveRescues(t, row, x.ability, x.dc).some(y => y.ok)){
        x.rolled = row; this._onHits.splice(i, 0, x);
        const txt = `<strong>${esc(t.name)}</strong> fails the ${esc(x.ability)} save — ${sv.total} vs DC ${x.dc} <span class="dim">(${esc(sv.detail)}) · ${esc(x.name)}</span>`;
        this._setResult(txt, true); this._log.unshift(txt);
        this._render(); return;
      }
    } else if (x.rolled){ why = x.ability + ' save ' + x.rolled.total + ' vs DC ' + x.dc + ' (' + x.rolled.detail + ')'; tot = x.rolled.total; }
    else if (!x.dc) why = '';
    if (!snapped) snap(`${x.name} → ${t.name}: ${this._ohWhat(x)}`);
    if (x.score){
      const txt = `<strong>${esc(t.name)}</strong> — ${esc(C._lowerScore(t, x.score.ab, x.amt).line)} <span class="dim">until a short or long rest · ${esc(x.name)}</span>`;
      this._setResult(txt, true); this._log.unshift(txt);
      save(); C._render?.(); panelDefs.party?._render?.(); this._render();
      return;
    }
    if (x.drain){
      // The tracker's own max-HP reduction: kept until a long rest, and the
      // party record's when it is a character.
      const C = panelDefs.combat, ti = state.combatants.indexOf(t);
      if (fail && C && typeof C._reduceMaxHpAt === 'function' && ti >= 0) C._reduceMaxHpAt(ti, x.amt, x.name);
      const now = state.combatants.find(c => c.id === x.tgtId) || t;
      const txt = `<strong>${esc(t.name)}</strong> ${fail ? '— max HP −' + x.amt + ' (now ' + now.hpMax + ')' : 'resists — max HP unchanged'}`
        + (why ? ` <span class="dim">(${esc(why)})</span>` : '') + ` <span class="dim">· ${esc(x.name)}</span>`;
      this._setResult(txt, true); this._log.unshift(txt);
      save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
      return;
    }
    // What it can't have (a stat block's or a sheet's immunity, a paladin's
    // aura): not put on. A hit's condition took no notice of either.
    const C0 = panelDefs.combat;
    const immune = fail && C0 && typeof C0._condImmune === 'function' ? [x.cond].concat(x.also ? [x.also] : []).filter(n => n && C0._condImmune(t, n)) : [];
    if (fail){
      const add = [x.cond].concat(x.also ? [x.also] : []).filter(n => n && !immune.includes(n));
      t.conditions = [...new Set([...(t.conditions || []), ...add])];
      // Who holds it: a grapple ends with them, and (2024) the grappled
      // creature's attacks on anyone else are at disadvantage.
      // (and what it deals each turn while it holds: x.dot, as the tracker's turns start)
      if (add.includes('Grappled')) t.grappledBy = Object.assign({ id: x.srcId, name: x.srcName, escape: x.escape || null, also: x.also || null }, x.dot ? { dot: Object.assign({ name: x.name }, x.dot) } : {});
      if (add.includes('Charmed') && x.srcId) t.charmedBy = { id: x.srcId, name: x.srcName };
      if (add.includes('Frightened') && x.srcId) t.frightenedBy = { id: x.srcId, name: x.srcName };
      // What the condition deals each turn while it lasts (an ice spider's
      // web: "Restrained by webbing, and takes 1 cold damage at the start of
      // each of its turns"): the tracker's turns bring the card.
      // …or it was swallowed (a 2014 behir's, toad's, purple worm's: _swallow)
      if (x.swallow && add.includes('Restrained') && C0 && typeof C0._swallow === 'function') C0._swallow(t, x.swallow, { id: x.srcId, name: x.srcName }, x.name);
      // …or set on fire, Burning, covered in acid (sktOngoingOf)
      if (x.ongoing && C0 && typeof C0._ongoing === 'function') C0._ongoing(t, x.ongoing, { id: x.srcId, name: x.srcName }, x.name);
      // …or latched on (a stirge, a tick, a darkmantle)
      if (x.attach && C0 && typeof C0._attach === 'function') C0._attach(t, x.attach, { id: x.srcId, name: x.srcName }, x.name);
      if (x.dot && x.dot.cond && !/^grappled$/i.test(x.dot.cond) && add.includes(x.dot.cond)) t.condDots = Object.assign({}, t.condDots, { [x.dot.cond]: Object.assign({ name: x.name, byId: x.srcId || null, by: x.srcName || '' }, x.dot) });
      // Its duration and its repeat save, on the tracker's own condition
      // timer: the save comes up at the end of each of the target's turns.
      const C = panelDefs.combat, ti = state.combatants.indexOf(t);
      // (held by a spell's concentration — Ensnaring Strike: it ends with it)
      if ((x.dur || x.repeat || x.concSpell) && C && typeof C._setCondTimer === 'function' && ti >= 0 && add.includes(x.cond))
        C._setCondTimer(ti, x.cond, Object.assign({}, x.dur || {}, x.repeat ? { save: { ab: x.ability.toLowerCase(), dc: x.dc } } : {}, x.concSpell && x.srcId ? { conc: { id: x.srcId, spell: x.concSpell } } : {}));
      if (x.noHeal && C && ti >= 0 && add.includes(x.cond)) C._setCondTimer(ti, 'Unhealing', { with: x.cond });
      if (x.free && C && ti >= 0 && add.includes(x.cond)) C._setCondTimer(ti, x.cond, Object.assign({}, (state.combatants[ti].condTimers || {})[x.cond], { free: Object.assign({}, x.free, { dc: x.free.dc || x.dc }) }));
      // (the second of two, for as long: Deafened with a Thunderbolt's
      // Blinded — it stayed on with no end)
      // (or for as long as the first lasts — a couatl's Unconscious while its
      // poison does, a hellwasp's Paralyzed; a grapple's goes with the grapple)
      if (x.also && C && typeof C._setCondTimer === 'function' && ti >= 0 && add.includes(x.also) && add.includes(x.cond) && (x.alsoTimed ? !!x.dur : x.cond !== 'Grappled'))
        C._setCondTimer(ti, x.also, Object.assign({}, x.alsoTimed ? x.dur : {}, { with: x.cond }));
    }
    // Failed by 5 or more: "the target is also unconscious while poisoned in
    // this way" (a drow's hand crossbow), "also paralyzed while poisoned" (a
    // thri-kreen's bite). Only read, it was; failed at the table, it's said.
    let by5 = '';
    if (fail && x.by5 && C && typeof C._inflictBy5 === 'function'){
      const g = tot != null ? C._inflictBy5(t, x, tot, x.dc) : '';
      by5 = g === 'applied' ? ', and ' + esc(x.by5.cond.toLowerCase()) + ' — failed by 5 or more' + (x.by5.with ? ' (while ' + esc(x.cond.toLowerCase()) + ')' : '')
        : g === 'immune' ? ', but can’t be ' + esc(x.by5.cond.toLowerCase())
        : tot == null ? ' <span class="dim">— if it failed by 5 or more, ' + esc(x.by5.cond.toLowerCase()) + ' too</span>' : '';
    }
    // pushed straight away from the one whose hit it was, square by square
    let pushed = '';
    if (fail && x.push && this._sizeOk(t, x.pushMax)){
      const B = this._bm(), tt = this._tokenFor(t), src = this._order().find(c => c.id === x.srcId), ct = src && this._tokenFor(src);
      const on = B && B._body && tt && ct && typeof B.pushToken === 'function', ft = on ? B.pushToken(tt.id, { x: ct.x, y: ct.y, size: ct.size || 1 }, x.push, true) : 0;
      pushed = x.push < 0 ? this._movedTxt(x.push, ft, on) : ft ? 'pushed ' + ft + ' ft away' : 'pushed ' + x.push + ' ft away (move its token)';
    }
    const got = [x.cond].concat(x.also ? [x.also] : []).filter(n => n && !immune.includes(n));
    const condTxt = !x.cond ? '' : fail && immune.length ? (got.length ? 'is ' + esc(got.join(' and ').toLowerCase()) + ' but ' : '') + 'can’t be ' + esc(immune.join(' or ').toLowerCase()) + (C0._condImmune(t, immune[0]) !== 'immune' ? ' (' + esc(C0._condImmune(t, immune[0])) + ')' : '')
      : x.swallow && t.swallowedBy ? 'is ' + (t.swallowedBy.verb || 'swallowed') + (t.swallowedBy.blinded ? ' — blinded and restrained' : ' — restrained')
      // ("has disadvantage on INT saves": a psychic gray ooze's Pseudopod)
      : SKT_TAG_RE.test(x.cond) ? esc(sktCondVerb(x.cond)) + (x.also ? ' and ' + esc(sktCondVerb(x.also).replace(/^has /, '')) : '')
      : 'is ' + esc(x.cond.toLowerCase()) + (x.also ? ' and ' + esc(x.also.toLowerCase()) : '');
    const ogTxt = [fail && x.ongoing && t.ongoing && t.ongoing[x.ongoing.key] ? 'is ' + esc(x.ongoing.label) + ' — ' + esc(x.ongoing.parts.map(p => (String(p.dice) === String(p.avg) ? p.avg : p.dice) + ' ' + p.type).join(' + ')) + ' at the start of each of its turns' : '',
      fail && x.attach && t.ongoing && t.ongoing['att:' + x.srcId] ? 'has ' + esc(x.srcName) + ' attached' + (x.attach.parts.length ? ' — ' + esc(x.attach.parts.map(p => (String(p.dice) === String(p.avg) ? p.avg : p.dice) + ' ' + (p.type || 'hit points')).join(' + ')) + ' at the start of each of its turns' : '') : ''].filter(Boolean).join(' and ');
    const txt = `<strong>${esc(t.name)}</strong> ${fail ? [pushed ? 'is ' + esc(pushed) : '', condTxt + by5, ogTxt].filter(Boolean).join(' and ') :'resists — not ' + esc(this._ohWhat(x)) + (x.onSave ? ', but ' + esc(x.onSave) : '')}`
      + (why ? ` <span class="dim">(${esc(why)})</span>` : '') + ` <span class="dim">· ${esc(x.name)}</span>`;
    this._setResult(txt, true);
    this._log.unshift(txt);
    save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
  },
  // ─── What a character's hit adds ─────────────────────────────────────────
  // Sneak Attack, Hunter's Mark, Hex, Divine Smite, a Gloom Stalker's
  // Dreadful Strike: on the sheet they were buttons whose damage went
  // nowhere. Here, after the character's hit, each is a click that rolls it
  // (doubled on a critical) and applies it to the creature they hit.
  _pcExtraOptions(h){
    const c = this._order().find(x => x.id === h.atkId), t = this._order().find(x => x.id === h.tgtId);
    const p = c ? this._partyOf(c) : null; if (!p || !t) return [];
    const sh = p.sheet || {}, out = [], ed = this._edOf(c), weapon = !h.spell;
    const sa = (p.resources || []).find(r => r.name === 'Sneak Attack' && r.die);
    // "a finesse or a ranged weapon" (a sheet with no properties recorded: the
    // DM's call) — never an Unarmed Strike, which is no weapon at all.
    const finesse = (!h.props || h.props.includes('F') || h.ranged) && !/unarmed strike/i.test(h.label || '');
    if (sa && weapon && finesse && ((c.onceTurn || {})['Sneak Attack'] !== this._turnKey())){
      const ally = this._allyBeside(c, t), ok = h.mode > 0 || (!!ally && h.mode >= 0);
      const full = parseInt(sa.die, 10) || 0, cun = this._cunningFor(p, t, full), picked = (h.cun || []).map(n => cun.find(x => x.name === n)).filter(Boolean);
      const left = Math.max(0, full - picked.reduce((n, x) => n + x.cost, 0));
      out.push({ key: 'sa', label: 'Sneak Attack', dice: left ? left + 'd6' : '', type: h.type, once: true, ok, cun, picked, full,
        two: ((sh.featureList || []).some(f => f.name === 'Improved Cunning Strike' && !f.info)),
        why: h.mode > 0 ? 'with advantage' : ally && h.mode >= 0 ? ally.name + ' is beside the target' : 'needs advantage, or an ally beside the target (without disadvantage)' });
    }
    // A 2024 Assassin's Surprising Strikes: in the first round, a Sneak
    // Attack's hit takes extra damage equal to the Rogue level.
    if (h.used.includes('sa') && (+state.combatRound || 1) === 1
        && (sh.featureList || []).some(f => f && f.name === 'Assassinate' && !f.info && /Surprising Strikes/.test(f.text || ''))){
      const lv = ((sh.classLevels || []).find(x => x && x.cls === 'rogue') || {}).level || +p.level || 1;
      out.push({ key: 'ss', label: 'Surprising Strikes', dice: String(lv), type: h.type, once: true, ok: true, noCrit: true, why: 'the first round: your Rogue level, with the Sneak Attack' });
    }
    const conc = String(p.concentration || '');
    // (a mark on a creature now down or gone is no mark: it can be moved)
    const markOn = k => { const m = (c.marks || {})[k]; if (!m || m.tgt === t.id) return null; return this._order().some(x => x.id === m.tgt && !x.dead && (x.hp || 0) > 0) ? m : null; };
    // (2024: "whenever you hit it with an attack roll" — a spell's too; 2014: a weapon attack)
    if ((weapon || ed !== '2014') && /Hunter.s Mark/i.test(conc)){ const off = markOn('hm');
      out.push({ key: 'hm', label: 'Hunter’s Mark', dice: '1d6', type: ed === '2014' ? h.type : 'force', ok: !off, why: off ? 'the mark is on ' + off.name + ' — move it with a Bonus Action' : 'on the marked creature' }); }
    if (/^Hex\b/i.test(conc)){ const off = markOn('hex');
      out.push({ key: 'hex', label: 'Hex', dice: '1d6', type: 'necrotic', ok: !off, why: off ? 'the curse is on ' + off.name : 'on the cursed creature' }); }
    { const cu = sktCurseOf(t); if (cu && cu.curse === 'hurt' && cu.cby === c.id) out.push({ key: 'curse', label: 'Bestow Curse', dice: '1d8', type: 'necrotic', ok: true, why: 'the curse on ' + t.name }); }
    const smite = (sh.activations || []).some(a => /Divine Smite|Paladin.s Smite/.test(a.name)) || (sh.spells || []).includes('Divine Smite');
    if (smite && weapon && !h.ranged && !(h.thrown && ed === '2014')){
      // Any slot it has, not only the lowest: a bigger smite on the hit that
      // matters, as D&D Beyond lets you choose. 2014 caps the dice at 5d8 (6d8
      // on a fiend or undead); the 2024 spell has no cap. And 2024's
      // Paladin's Smite: the spell once without a slot. (2024: a Bonus Action
      // spell — not with the Bonus Action spent.)
      const slots = sh.spellSlots || {};
      const lvs = Object.keys(slots).map(Number).filter(l => l >= 1 && (slots[l].total - (slots[l].expended || 0)) > 0).sort((a, b) => a - b);
      const free = ed !== '2014' ? (p.resources || []).find(r => /^Paladin.s Smite$/.test(r.name) && (+r.current || 0) > 0) : null;
      const ty = String((((this._entryOf(t) || {})._raw || {}).type && ((this._entryOf(t)._raw.type.type) || this._entryOf(t)._raw.type)) || '').toLowerCase();
      const fu = /fiend|undead/.test(ty), ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
      const nOf = lv => (ed === '2014' ? Math.min(5, 1 + lv) : 1 + lv) + (fu ? 1 : 0);
      const ba = ed !== '2014' && c.bonusUsed, done = h.used.some(k => /^smite/.test(k));
      const why = s => s + (fu ? ', +1d8 against ' + (ty.includes('fiend') ? 'a fiend' : 'the undead') : '') + (ba ? ' — the Bonus Action is spent' : '');
      if (!done && free) out.push({ key: 'smite:free', label: 'Divine Smite (free)', dice: nOf(1) + 'd8', type: 'radiant', res: free.name, ok: !ba, smite: true, why: why('Paladin’s Smite: no slot (' + free.current + ' left)') });
      if (!done) lvs.forEach((lv, k) => out.push({ key: k === 0 ? 'smite' : 'smite:' + lv, label: k === 0 ? 'Divine Smite' : 'Smite (' + ORD[lv] + ')', dice: nOf(lv) + 'd8', type: 'radiant', slot: lv, ok: !ba, smite: true,
        why: why('a ' + ORD[lv] + '-level slot') }));
    }
    // A spell the hit carries (HIT_SPELLS), prepared, with a slot for it and
    // the Bonus Action free — any slot it has, as Divine Smite. Cast from
    // the sheet, its extra damage went nowhere and its save was the DM's to
    // remember. (2014's are cast before the hit, and aren't offered here.)
    const hsR = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[ed];
    if (weapon && hsR && typeof sktRulesSpell === 'function' && !h.used.some(k => /^hs:/.test(k))){
      const unarmedHit = /unarmed strike/i.test(h.label || ''), slots = sh.spellSlots || {}, ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
      const ba = !!c.bonusUsed && sktRuleOn('economy'), dc = parseInt(sh.spellSaveDc, 10) || 0;
      Object.keys(this.HIT_SPELLS).forEach(name => {
        if (!(sh.spells || []).includes(name)) return;
        const s = sktRulesSpell(hsR, name), when = String((([].concat((s && s.time) || []))[0] || {}).condition || '');
        if (!s || !/\bafter hitting\b/i.test(when)) return;
        // ("a Ranged weapon": not a thrown one, nor a fist; "a Melee weapon or an Unarmed Strike"; "a weapon": not a fist)
        if (/Ranged weapon/i.test(when) ? !(h.ranged && !h.thrown) || unarmedHit : /Melee weapon/i.test(when) ? !!h.ranged : unarmedHit) return;
        const d = this.HIT_SPELLS[name], conc = [].concat(s.duration || []).some(x => x && x.concentration);
        Object.keys(slots).map(Number).filter(l => l >= s.level && (slots[l].total - (slots[l].expended || 0)) > 0).sort((a, b) => a - b).forEach((lv, k) => {
          const up = lv - s.level, step = d.step ? this._upDice(d.step, d.step, up) : '';
          const say = d.say ? d.say.replace('{dc}', dc).replace('{step}', step) : '';
          out.push({ key: 'hs:' + name + (k ? ':' + lv : ''), label: k ? name + ' (' + ORD[lv] + ')' : name, dice: d.extra ? this._upDice(d.extra, d.step, up) : '', type: d.type || '',
            slot: lv, ok: !ba, hitSpell: { name, conc, lvl: lv, dc }, say,
            queue: d.q ? [Object.assign({ cond: d.q.cond, ability: d.q.ability, dc }, d.q.push ? { push: d.q.push } : {}, d.q.repeat ? { repeat: true } : {}, d.q.dur ? { dur: Object.assign({}, d.q.dur, d.q.dur.kind === 'end-next' ? { by: c.id, byName: c.name } : {}) } : {}, d.q.conc ? { concSpell: name } : {})] : [],
            why: ba ? 'the Bonus Action is spent' : 'a ' + ORD[lv] + '-level slot and the Bonus Action' + (conc ? '; concentration' : '') });
        });
      });
    }
    // A monk's hit: Stunning Strike, and a Warrior of Mercy's Hand of Harm —
    // each a Focus Point (ki, in 2014), each once a turn (Stunning Strike:
    // 2024 only). Unarmed or a monk weapon — melee; a sheet's weapon list
    // doesn't say which are monk weapons, so any melee weapon is the DM's call.
    const feat = n => (sh.featureList || []).some(f => f.name === n && !f.info);
    const focus = (p.resources || []).find(r => /^(Focus Points|Ki|Ki Points)$/.test(r.name));
    const unarmed = /unarmed strike/i.test(h.label || ''), once = k => (c.onceTurn || {})[k] === this._turnKey();
    if (focus && (+focus.current || 0) >= 1 && weapon && !h.ranged && !(h.thrown && ed === '2014')){
      const wis = Math.floor((((p.abilities || {}).wis) || 10) / 2) - 5, pb = +sh.profBonus || 2;
      const by = { by: c.id, byName: c.name };
      if (feat('Stunning Strike') && !(ed !== '2014' && once('Stunning Strike')))
        out.push({ key: 'stun', label: 'Stunning Strike', dice: '', once: ed !== '2014', ok: true, res: focus.name,
          why: '1 ' + (focus.name === 'Focus Points' ? 'Focus Point' : 'ki point') + ' — DC ' + (8 + pb + wis) + ' Con save or stunned',
          queue: [{ cond: 'Stunned', ability: 'Con', dc: 8 + pb + wis, dur: Object.assign({ kind: ed === '2014' ? 'end-next' : 'start-next' }, by),
                    onSave: ed === '2014' ? '' : 'its Speed is halved and the next attack against it has advantage, until the start of ' + c.name + '’s next turn' }] });
      if (feat('Hand of Harm') && unarmed && !once('Hand of Harm')){
        const ma = (sh.activations || []).find(a => /^Unarmed Strike \(Martial Arts\)/.test(a.name));
        const lvl = ((sh.classLevels || []).find(x => x.cls === 'monk') || {}).level || p.level || 1;
        const die = ((ma && /^\d*d\d+/.exec(String(ma.dice || ''))) || [])[0]
          || (ed === '2014' ? ['1d4', '1d6', '1d8', '1d10'] : ['1d6', '1d8', '1d10', '1d12'])[lvl >= 17 ? 3 : lvl >= 11 ? 2 : lvl >= 5 ? 1 : 0];
        out.push({ key: 'harm', label: 'Hand of Harm', dice: die + (wis ? (wis > 0 ? '+' : '') + wis : ''), type: 'necrotic', once: true, ok: true, res: focus.name,
          why: '1 ' + (focus.name === 'Focus Points' ? 'Focus Point' : 'ki point') + (feat('Physician’s Touch') || feat("Physician's Touch") ? ' — and Physician’s Touch can poison it' : ''),
          queue: feat('Physician’s Touch') || feat("Physician's Touch") ? [{ cond: 'Poisoned', dur: Object.assign({ kind: 'end-next' }, by) }] : [] });
      }
    }
    // A feature's own extra damage (Dreadful Strike, Divine Strike, Psionic
    // Strike…): what its note says — a weapon hit, once a turn — and a pool of
    // the same name (or named in the note) that it spends. Limited uses are
    // once a turn too: Dreadful Strike and Psionic Strike both say so.
    sktExtraDmg(p).forEach((x, i) => {
      if (!x || !x.dice) return;
      const note = String(x.note || '');
      // A switch's own damage (Giant's Might, Chromatic Infusion): only while
      // it's on, and paid for by turning it on — the hit spends nothing. Its
      // pool of the same name was spent again by each hit's offer.
      const sw = this._featureStates(p).some(s => s.key === x.label);
      if (sw && !(p.active || {})[x.label]) return;
      // A pool the note names is spent only where the note says to spend it:
      // Lunar Form's "a Wild Shape form's attack" names Wild Shape, and spent
      // a use of it on every hit.
      const pool = sw ? null : (p.resources || []).find(r => r.name === x.label) || (/\b(?:spend|expend)/i.test(note) ? (p.resources || []).find(r => r.name && note.includes(r.name)) : null);
      if (pool && (+pool.current || 0) < 1) return;
      // A beast form's attack adds only what a beast form's hit does (Lunar
      // Form, Primal Strike); what only a beast form's hit adds is not a
      // weapon's. Lunar Form came up on a druid's sickle and Starry Wisp.
      const beast = /beast[- ]form|wild shape form/i.test(note);
      if (h.ws ? !beast : beast && !/weapon/i.test(note)) return;
      // "with a weapon": an Unarmed Strike is not one (2024), unless the
      // feature names it too (Giant's Might).
      if (!h.ws && /weapon/i.test(note) && !(weapon && (!unarmed || /unarmed/i.test(note)))) return;
      // Someone else's hit (Violent Attraction), the drake's bite, the target
      // of a Divine Smite: not this hit's, or not until the smite.
      if (/^(?:\S+ ){0,6}When another creature\b|\bdrake's Bite\b/i.test(note)) return;
      // The attack made as one drops to 0 (Blaze of Glory): not any hit's.
      // (the trigger is in the feature's text, not always the damage's sentence)
      const ft0 = String(((sh.featureList || []).find(f => f && f.name === x.label) || {}).text || '');
      if (/\breduced to 0 hit points\b/i.test(note) || (/\bwhen you are reduced to 0 hit points\b/i.test(ft0) && /\b(?:the|that|this) attack\b/i.test(note))) return;
      // "On your first turn of each combat" (2014 Dread Ambusher's 1d8): the
      // first round only. It was offered on every hit of the fight.
      const ftx = /\bthat (?:attack|turn)\b/i.test(note) ? String(((sh.featureList || []).find(f => f && f.name === x.label) || {}).text || '') : '';
      if (/\bfirst turn\b/i.test(note + ' ' + ftx) && (+state.combatRound || 1) > 1) return;
      if (/target of your Divine Smite/i.test(note) && !h.used.some(k => /^smite/.test(k))) return;
      // "if it hasn't taken a turn yet in the current combat" (a bugbear's
      // Surprise Attack): offered on every hit of the fight.
      if (/hasn(?:'|’)t taken a turn/i.test(note) && !this._notYetActed(t)) return;
      // Reckless Attack and a Strength attack (Frenzy, Brutal Strike) — and
      // Brutal Strike only on the roll that gave up its advantage for it.
      if (/Reckless Attack/.test(note) && !((p.active || {})['Reckless Attack'])) return;
      if (/\bStrength\b/.test(note) && !h.str) return;
      if (x.label === 'Brutal Strike' && !h.brutal) return;
      if (x.label === 'Elemental Cleaver' && (p.active || {})['Elemental Cleaver']) return;   // (in the damage already)
      // A creature picked with a Bonus Action first: Slayer's Prey's (until
      // another is picked), Planar Warrior's (that turn, its next hit) — on
      // that creature only. Kensei's Shot: a ranged hit, the turn it's used.
      // Each was offered on every hit, picked or not.
      const pick = { "Slayer's Prey": 'slay', 'Planar Warrior': 'planar' }[x.label], mk0 = pick && (c.marks || {})[pick];
      if (pick && (!mk0 || mk0.tgt !== t.id || (pick === 'planar' && mk0.turn !== this._turnKey()))) return;
      if (x.label === "Kensei's Shot" && !((h.ranged || h.thrown) && ((c.marks || {}).kshot || {}).turn === this._turnKey())) return;
      // "if it's missing any of its Hit Points" — before this hit, or every
      // first hit would qualify by hurting it.
      if (/missing any (?:of its )?hit points|below its hit point maximum/i.test(note) && !(h.hpBefore != null && h.hpMaxT != null && h.hpBefore < h.hpMaxT)) return;
      if (/during your rage|while (?:you(?:'|’)re |you are )?raging|while your rage/i.test(note) && !p.rage) return;
      const onceT = !!(x.once || pool || pick === 'planar' || /once (?:per|on each of your|each) turn|(?:first|once) [a-z ]*each turn|each turn/i.test(note));
      if (onceT && once(x.label)) return;
      const base = { label: x.label, dice: x.dice, type: '', ok: true, once: onceT, res: pool ? pool.name : undefined, beast,
        why: note + (pool ? ' (' + pool.current + ' left)' : '') };
      // A type the player chooses (Primal Strike's cold, fire, lightning or
      // thunder): the one they last chose, and the others behind a button; all
      // of them until there is one.
      if (x.types){
        if (h.used.some(k => k.startsWith('x' + i + ':'))) return;
        const last = (p.spType || {})[x.label], known = x.types.includes(last), all = !known || h.xall === i;
        (all ? x.types : [last]).forEach(ty => out.push(Object.assign({}, base, { key: 'x' + i + ':' + ty, type: ty, showType: true, pickT: ty })));
        if (!all) out.push({ key: 'x' + i + ':?', label: 'Other type', dice: '', type: '', ok: true, xall: i, why: x.label + ' as another damage type' });
        return;
      }
      out.push(Object.assign({ key: 'x' + i }, base));
    });
    // A Battle Master's maneuver: one a hit, a Superiority Die each.
    const sdie = (p.resources || []).find(r => r.name === 'Superiority Dice');
    if (sdie && (+sdie.current || 0) >= 1 && weapon && !h.used.some(k => /^mv:/.test(k))){
      const ab = p.abilities || {}, md = k => Math.floor(((+ab[k] || 10) - 10) / 2);
      const dc = 8 + (+sh.profBonus || 2) + Math.max(md('str'), md('dex'));
      const die = '1d' + (parseInt(String(sdie.die || 'd8').replace(/^\d*d/i, ''), 10) || 8);
      const SZ = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
      const tSize = String(t.isPC ? (((this._partyOf(t) || {}).sheet || {}).size || 'Medium') : ((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium')).toLowerCase().split(/\s/)[0];
      const by = { by: c.id, byName: c.name };
      (sh.activations || []).forEach(a => {
        const M = a && this.MANEUVERS[a.name]; if (!M || a.resource !== 'Superiority Dice') return;
        const big = M.large && SZ.indexOf(tSize) > SZ.indexOf('large');
        if (M.sweep){
          if (h.ranged || h.thrown) return;
          const t2 = this._order().find(x => x.id === this._armed && x.id !== t.id && x.id !== c.id && (x.hp || 0) > 0 && this._sideOf(x) !== this._sideOf(c));
          const ft = t2 ? this._feetBetween(t, t2) : null, near = t2 && (ft == null || ft <= 5), hits = t2 && h.total != null && h.total >= (t2.ac || 10);
          out.push({ key: 'mv:' + a.name, label: a.name, dice: die, type: h.type, ok: !!(near && hits), res: sdie.name, sweep: t2 && near && hits ? t2.id : null,
            why: !t2 ? 'arm a second creature within 5 ft of ' + t.name + ' on the right' : !near ? t2.name + ' is ' + ft + ' ft from ' + t.name : !hits ? 'the roll (' + h.total + ') would miss ' + t2.name + ' (AC ' + t2.ac + ')' : t2.name + ' takes the die’s damage' });
          return;
        }
        out.push({ key: 'mv:' + a.name, label: a.name, dice: die, type: h.type, ok: true, res: sdie.name, distract: !!M.distract,
          why: 'a Superiority Die (' + sdie.current + ' left) on the damage' + (M.save ? ' — DC ' + dc + ' ' + M.save + ' save' : '') + (big ? '; ' + t.name + ' is ' + tSize + ', too big' : ''),
          say: big ? '' : M.say ? (M.save ? 'DC ' + dc + ' ' + M.save + ' save: ' : '') + M.say : '',
          queue: (M.cond || M.push) && !big ? [{ cond: M.cond || null, push: M.push, ability: M.save, dc, dur: M.dur ? Object.assign({ kind: M.dur }, by) : undefined }] : [] });
      });
    }
    // Open Hand Technique: a Flurry of Blows hit — Addle, Push or Topple, at
    // the monk's DC (8 + proficiency + WIS). One a hit, no cost.
    if (h.flurry && feat('Open Hand Technique') && !h.used.some(k => /^oht:/.test(k))){
      const odc = 8 + (+sh.profBonus || 2) + Math.floor((((p.abilities || {}).wis || 10) - 10) / 2);
      const by = { by: c.id, byName: c.name };
      out.push({ key: 'oht:topple', label: 'Topple', dice: '', ok: true, why: 'Open Hand Technique — DC ' + odc + ' Dex save or prone', queue: [{ cond: 'Prone', ability: 'Dex', dc: odc }] });
      out.push({ key: 'oht:push', label: 'Push', dice: '', ok: true, why: 'Open Hand Technique — DC ' + odc + ' Str save or pushed up to 15 ft', queue: [{ cond: null, push: 15, ability: 'Str', dc: odc }] });
      out.push({ key: 'oht:addle', label: 'Addle', dice: '', ok: true, addle: true,
        why: 'Open Hand Technique — ' + (ed === '2014' ? 'it can’t take reactions until the end of your next turn' : 'it can’t make opportunity attacks until the start of its next turn'),
        say: ed === '2014' ? 'it can’t take reactions until the end of ' + c.name + '’s next turn' : 'it can’t make opportunity attacks until the start of its next turn' });
    }
    // Savage Attacker: once a turn, the weapon's damage dice rolled again and
    // the better roll used (2014: a melee weapon).
    // Push (a weapon mastery): a Large or smaller creature 10 ft straight away —
    // the token moved on the map, when both are on it.
    if (String(h.mastery || '').toLowerCase() === 'push' && weapon){
      const SZ = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
      const tSize = String(t.isPC ? (((this._partyOf(t) || {}).sheet || {}).size || 'Medium') : ((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium')).toLowerCase().split(/\s/)[0];
      const B = this._bm(), tt = this._tokenFor(t), ct = this._tokenFor(c);
      const big = SZ.indexOf(tSize) > SZ.indexOf('large');
      out.push({ key: 'push', label: 'Push 10 ft', dice: '', push: true, ok: !big && !!(B && B._body && tt && ct),
        why: big ? t.name + ' is ' + tSize + ' — too big to push' : !(B && B._body && tt && ct) ? 'move ' + t.name + ' 10 ft away yourself (its token and yours on the open map, and this does it)' : 'move ' + t.name + ' 10 ft straight away from you' });
    }
    // Cleave (a weapon mastery): the same weapon at a second creature within
    // 5 ft of the first — the one armed on the right — once a turn.
    if (String(h.mastery || '').toLowerCase() === 'cleave' && weapon && !h.cleave && !once('Cleave')){
      const t2 = this._order().find(x => x.id === this._armed && x.id !== t.id && x.id !== c.id && (x.hp || 0) > 0 && this._sideOf(x) !== this._sideOf(c));
      const ft = t2 ? this._feetBetween(t, t2) : null;
      const near = t2 && (ft == null || ft <= 5);
      out.push({ key: 'cleave', label: 'Cleave', dice: '', cleave: true, once: true, ok: !!near,
        why: near ? 'attack ' + t2.name + ' with the ' + h.label + ' — its damage without your ability modifier'
          : t2 ? t2.name + ' is ' + ft + ' ft from ' + t.name + ' — Cleave needs one within 5 ft' : 'arm a second creature within 5 ft of ' + t.name + ' on the right' });
    }
    // Grappler (2024), Punch and Grab: an Unarmed Strike that hits as part of
    // the Attack action can grapple as well as deal its damage — once a turn.
    if (unarmed && ed !== '2014' && feat('Grappler') && !once('Punch and Grab') && !(t.grappledBy && t.grappledBy.id === c.id && this._hasCond(t, 'grappled')))
      out.push({ key: 'grab', label: 'Punch and Grab', dice: '', grab: true, once: true, ok: true,
        why: 'grapple ' + t.name + ' too — its Strength or Dexterity save, as a grapple' });
    const savage = (sh.featureList || []).some(f => f && f.name === 'Savage Attacker' && !f.info) || (p.feats || []).some(f => /^Savage Attacker$/i.test(String(f && f.name || f)));
    if (savage && h.wDice && h.wSum != null && !once('Savage Attacker') && !(ed === '2014' && (h.ranged || h.thrown)))
      out.push({ key: 'savage', label: 'Savage Attacker', dice: '', savage: true, type: h.type, once: true, ok: true,
        why: 'roll the ' + h.wName + '’s ' + h.wDice.replace(/[+-]\s*\d+(?!\s*d)/g, '').trim() + ' again (they came to ' + h.wSum + ') and keep the better' });
    // Fury of the Small (a goblin): a creature larger than you, once a turn —
    // the proficiency bonus (2024) or your level (2014), from its uses.
    const fury = (p.resources || []).find(r => r.name === 'Fury of the Small');
    if (fury && (+fury.current || 0) >= 1 && !once('Fury of the Small')){
      const SZ = this._SIZES, tSize = this._sizeWord(t);
      const mine = SZ.indexOf(String(sh.size || 'Small').toLowerCase()), theirs = SZ.indexOf(tSize);
      if (mine >= 0 && theirs > mine){
        const n = ed === '2014' ? (+p.level || 1) : (+sh.profBonus || 2);
        out.push({ key: 'fury', label: 'Fury of the Small', dice: String(n), type: h.type, once: true, ok: true, res: fury.name,
          why: t.name + ' is ' + tSize + ', larger than you (' + fury.current + ' left)' });
      }
    }
    // A goliath's Giant Ancestry, on a hit: Fire's Burn (1d10 fire), Frost's
    // Chill (1d6 cold, its Speed 10 lower until the start of your next turn),
    // Hill's Tumble (a Large or smaller creature knocked Prone). Its button
    // spent a use and did nothing; the hit offered none.
    const ga = (p.resources || []).find(r => r && /^Giant Ancestry \((Fire|Frost|Hill)\)$/.test(r.name) && (+r.current || 0) > 0);
    if (ga){
      const k = /\((\w+)\)/.exec(ga.name)[1], left = ' (' + ga.current + ' left)';
      if (k === 'Fire') out.push({ key: 'ga', label: 'Fire’s Burn', dice: '1d10', type: 'fire', ok: true, res: ga.name, why: 'Giant Ancestry' + left });
      if (k === 'Frost') out.push({ key: 'ga', label: 'Frost’s Chill', dice: '1d6', type: 'cold', ok: true, res: ga.name, slowT: true, why: 'Giant Ancestry: and its Speed 10 lower until the start of your next turn' + left });
      if (k === 'Hill'){
        const SZ = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
        const tSize = String(t.isPC ? (((this._partyOf(t) || {}).sheet || {}).size || 'Medium') : ((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium')).toLowerCase().split(/\s/)[0];
        if (SZ.indexOf(tSize) <= SZ.indexOf('large')) out.push({ key: 'ga', label: 'Hill’s Tumble', dice: '', ok: true, res: ga.name, queue: [{ cond: 'Prone' }], why: 'Giant Ancestry: knocked Prone' + left });
      }
    }
    // Celestial Revelation on (a 2024 aasimar): once on each of its turns,
    // the proficiency bonus in radiant damage — necrotic, with the Shroud.
    if ((p.active || {})['Celestial Revelation'] && c.id === state.activeCombatantId && !once('Celestial Revelation')){
      const shroud = (p.active || {})['Celestial Revelation:opt'] === 'Necrotic Shroud';
      out.push({ key: 'crev', label: 'Celestial Revelation', dice: String(+sh.profBonus || 2) + ' ' + (shroud ? 'necrotic' : 'radiant'), type: shroud ? 'necrotic' : 'radiant', once: true, ok: true,
        why: 'once on each of your turns (' + ((p.active || {})['Celestial Revelation:opt'] || 'transformed') + ')' });
    }
    // A Valor bard's die, held: Combat Inspiration — "roll the Bardic
    // Inspiration die and add the number rolled to a weapon's damage roll it
    // just made". Only its AC use was offered (the reaction, when hit).
    if (p.bardicInspiration && weapon){
      const giver = p.bardicFrom ? (state.party || []).find(b => b && b.name === p.bardicFrom && b.id !== p.id) : null;
      if (giver && /valor/i.test(String(giver.subclass || (giver.build && giver.build.subclass) || ''))){
        const die = typeof p.bardicInspiration === 'string' ? p.bardicInspiration.replace(/^1?d/, 'd') : 'd6';
        out.push({ key: 'ci', label: 'Combat Inspiration', dice: '1' + die, type: h.type, ok: true, bardic: true, noCrit: true,
          why: 'the ' + die + ' from ' + giver.name + ', added to the damage — and used up' });
      }
    }
    // A beast form's hit: Sneak Attack, a smite, Savage Attacker and the rest
    // are the character's, not the beast's. A Hunter's Mark or a Hex held
    // through the change still counts — "whenever you hit it with an attack".
    if (h.ws) return out.filter(o => (o.beast || o.key === 'hm' || o.key === 'hex') && !h.used.includes(o.key));
    return out.filter(o => !h.used.includes(o.key));
  },
  _renderPcExtras(){
    const h = this._lastPcHit;
    if (!h || h.turn !== this._turnKey()) return '';
    const opts = this._pcExtraOptions(h); if (!opts.length) return '';
    const c = this._order().find(x => x.id === h.atkId), t = this._order().find(x => x.id === h.tgtId);
    return `<div class="tv-onhit tv-pcx"><span class="tv-onhit-l"><b>${esc(c.name)}</b> hit <b>${esc(t.name)}</b>${h.crit ? ' <span class="crit">(critical — the dice double)</span>' : ''} — add:</span>`
      + opts.map(o => `<button class="btn ${o.ok ? '' : 'tv-cant'}" data-tv="pcx" data-k="${esc(o.key)}" title="${esc(o.label + ': ' + (o.dice || 'no dice') + (o.type && o.dice ? ' ' + o.type : '') + (o.why ? ' — ' + o.why : ''))}">${esc(o.label)} ${esc(o.dice)}${o.showType ? ' ' + esc(o.type) : ''}${(o.picked || []).map(x => ' + ' + esc(x.name)).join('')}</button>`).join('')
      + `<button class="tv-manual-x" data-tv="pcxx" title="Nothing more" aria-label="Dismiss">✕</button>`
      + opts.filter(o => (o.cun || []).length).map(o => this._cunningChips(o)).join('') + '</div>';
  },
  // ─── A character's miss, and the dice that might still turn it ───────────
  // Zindle's Bardic Inspiration on Zoey, a Luck Point, Heroic Inspiration:
  // each spent after the d20 shows a miss. Turned into a hit, the swing goes
  // through _commit like any hit — damage, extras, what it inflicts.
  // A character's weapon mastery on a hit (2024): Vex and Sap leave a mark the
  // next attack reads, Topple queues its save, the rest are said.
  _masteryOnHit(o, t){
    const c = this._order().find(x => x.id === o.attackerId); if (!c || !t) return '';
    const k = String(o.mastery || '').toLowerCase();
    if (k === 'vex'){
      if (!(o.dmg > 0)) return '';
      c.vex = { tgt: t.id, left: 2 };
      return 'Vex: advantage on your next attack against ' + t.name;
    }
    if (k === 'sap'){ t.sapped = { by: c.id }; return 'Sap: ' + t.name + '’s next attack has disadvantage'; }
    if (k === 'topple'){
      const p = this._partyOf(c), pb = +((p && p.sheet) || {}).profBonus || this._pb((p && p.level) || 1);
      const dc = 8 + pb + (o.masteryMod || 0);
      this._queueOnHit({ onHit: { cond: 'Prone', dc, ability: 'Con' }, target: t, attacker: c.name, attackerId: c.id, label: o.label + ' (Topple)' });
      return 'Topple: DC ' + dc + ' CON or prone';
    }
    if (k === 'slow'){ if (!(o.dmg > 0)) return ''; t.slowed = { by: c.id }; return 'Slow: ' + t.name + '’s speed −10 ft until the start of your next turn'; }
    if (k === 'push') return 'Push: you can push ' + t.name + ' 10 ft away (Large or smaller)';
    if (k === 'cleave') return 'Cleave: one more attack against a creature within 5 ft of ' + t.name + ' (once a turn)';
    return '';
  },
  _pcMissOptions(m){
    const o = m.o, c = this._order().find(x => x.id === o.attackerId), t = this._order().find(x => x.id === o.target.id);
    const p = c ? this._partyOf(c) : null; if (!p || !t || o.image) return [];   // (it struck a mirror image)
    const ac = (sktAcOf(t) || 0) + (o.acBonus || 0), need = ac - o.total, ed = this._edOf(c), out = [];
    if (p.bardicInspiration){
      const die = typeof p.bardicInspiration === 'string' ? p.bardicInspiration.replace(/^1?d/, 'd') : 'd6';
      const top = +die.slice(1) || 6;
      out.push({ key: 'bi', label: 'Bardic Inspiration', dice: die, ok: o.nat !== 1 && need <= top,
        why: o.nat === 1 ? 'a natural 1 misses whatever is added' : need > top ? 'it needs ' + need + ' — more than a ' + die + ' can roll' : 'needs ' + need + ' or more on the ' + die + (p.bardicFrom ? ' (from ' + p.bardicFrom + ')' : '') });
    }
    const luck = (p.resources || []).find(r => r.name === 'Luck Points');
    if (luck && (+luck.current || 0) >= 1)
      out.push({ key: 'luck', label: 'Luck Point', dice: 'd20', ok: true, why: 'roll another d20 and keep the higher (' + luck.current + ' left)' });
    if (p.inspiration && ed !== '2014')
      out.push({ key: 'hero', label: 'Heroic Inspiration', dice: 'd20', ok: true, why: 'reroll the d20 — the new roll stands' });
    // A reaction that adds to the roll, the attacker's own or an ally's in the
    // fight: Guided Strike and War God's Blessing (+10, a Channel Divinity),
    // Oketra's Blessing (+10), Bend Luck (a d4, two Sorcery Points). Each
    // spends its Reaction and its cost. Only the missing character's own dice
    // were offered.
    this._order().forEach(w => {
      if (!w || !w.isPC || (w.hp || 0) <= 0 || this._incap(w)) return;
      const wp = this._partyOf(w); if (!wp) return;
      // (a reaction; or the attacker's own free use on its own roll — a 2014
      // War cleric's Guided Strike, "when you make an attack roll")
      (((wp.sheet || {}).activations) || []).filter(a => a && (a.action === 'Reaction' ? !w.reactionUsed
          : w.id === c.id && /\bwhen you make an attack roll\b/i.test(String(a.desc || '')))).forEach(a => {
        const d = String(a.desc || ''), react = a.action === 'Reaction';
        const plus = /\+10 bonus\b/i.test(d) && /\b(?:attack roll|the roll|that roll)\b/i.test(d) ? 10 : 0;
        const bd = /\broll (?:a |one )?1?d(\d+) and apply the number rolled as a (?:bonus or (?:a )?)?penalty\b/i.exec(d);
        if (!plus && !bd) return;
        // (one's own miss only where the text says "you or …")
        if (react && w.id === c.id && !/\byou or\b/i.test(d)) return;
        const pool = a.resource ? (wp.resources || []).find(r => r.name === a.resource) : null;
        if (a.resource && !(pool && (+pool.current || 0) >= (+a.amount || 1))) return;
        const die = bd ? +bd[1] : 0, top = plus || die;
        out.push({ key: 'ally:' + w.id + ':' + a.name, label: a.name + (w.id === c.id ? '' : ' (' + w.name + ')'), dice: plus ? '+' + plus : 'd' + die,
          ok: o.nat !== 1 && need <= top, ally: { wid: w.id, act: a, plus, die, react },
          why: o.nat === 1 ? 'a natural 1 misses whatever is added' : need > top ? 'it needs ' + need + ' — more than ' + (plus ? '+' + plus : 'a d' + die) + ' gives'
            : (plus ? '+' + plus : 'd' + die) + ' to the roll' + (react ? ', ' + (w.id === c.id ? 'its' : w.name + '’s') + ' Reaction' : '') + (pool ? (react ? ' and ' : ', ') + (+a.amount || 1) + ' ' + a.resource : '') });
      });
    });
    // Homing Strikes (Soulknife): "If you make an attack roll with your Psychic
    // Blades and miss the target, you can roll one Psionic Energy Die and add
    // the number rolled to the attack roll. If this causes the attack to hit,
    // the die is expended." It was a button beside the miss that did nothing.
    const pe = (p.resources || []).find(r => r && r.name === 'Psionic Energy');
    if (/^Psychic Blade/i.test(String(o.label || '')) && pe && (+pe.current || 0) >= 1 && (((p.sheet || {}).activations) || []).some(a => a && a.name === 'Homing Strikes')){
      const die = String(pe.die || 'd6').replace(/^\d*/, ''), top = +die.slice(1) || 6;
      out.push({ key: 'homing', label: 'Homing Strikes', dice: die, ok: o.nat !== 1 && need <= top, homing: top,
        why: o.nat === 1 ? 'a natural 1 misses whatever is added' : need > top ? 'it needs ' + need + ' — more than a ' + die + ' can roll' : 'a Psionic Energy die added — spent only if the attack then hits (' + pe.current + ' left)' });
    }
    // Graze (a weapon mastery): a miss still deals the ability modifier.
    if (String(o.mastery || '').toLowerCase() === 'graze' && (o.masteryMod || 0) > 0)
      out.push({ key: 'graze', label: 'Graze', dice: String(o.masteryMod) + (o.type ? ' ' + o.type : ''), ok: true, why: 'a miss with this weapon still deals ' + o.masteryMod + ' damage' });
    return out.filter(x => !m.used.includes(x.key));
  },
  _renderPcMiss(){
    const m = this._lastPcMiss;
    if (!m || m.turn !== this._turnKey()) return '';
    const opts = this._pcMissOptions(m); if (!opts.length) return '';
    const o = m.o, t = this._order().find(x => x.id === o.target.id);
    const ac = (sktAcOf(t) || 0) + (o.acBonus || 0);
    return `<div class="tv-onhit tv-pcmiss"><span class="tv-onhit-l"><b>${esc(o.attacker)}</b> missed <b>${esc(t ? t.name : '')}</b> — ${o.total} vs AC ${ac}${o.nat === 1 ? ' (a natural 1)' : ''}. Still:</span>`
      + opts.map(x => `<button class="btn ${x.ok ? '' : 'tv-cant'}" data-tv="pcmiss" data-k="${x.key}" title="${esc(x.label + ': ' + x.why)}"${x.ok ? '' : ' disabled'}>${esc(x.label)} ${esc(x.dice)}</button>`).join('')
      + `<button class="tv-manual-x" data-tv="pcmissx" title="It misses" aria-label="Dismiss">✕</button></div>`;
  },
  _rescueMiss(key){
    const m = this._lastPcMiss; if (!m || m.turn !== this._turnKey()) return;
    const x = this._pcMissOptions(m).find(y => y.key === key); if (!x || !x.ok) return;
    const o = m.o, c = this._order().find(y => y.id === o.attackerId), t = this._order().find(y => y.id === o.target.id), p = this._partyOf(c);
    if (!c || !t || !p) return;
    this._snapshot(`${c.name} · ${x.label}`);
    if (key === 'graze'){
      const before = t.hp;
      this._applyDamage(t, [{ amt: o.masteryMod, type: o.type || '' }], o.magical, false);
      const after = (this._order().find(y => y.id === t.id) || t).hp;
      this._lastPcMiss = null;
      const txt = `<strong>${esc(c.name)}</strong> — Graze: <strong>${o.masteryMod}${o.type ? ' ' + esc(o.type) : ''}</strong> to <strong>${esc(t.name)}</strong> on the miss <span class="dim">· ${before} → ${after}</span>`;
      this._setResult(txt, true); this._log.unshift(txt);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    const ac = (sktAcOf(t) || 0) + (o.acBonus || 0), was = o.total;
    let desc;
    if (key === 'bi'){
      const n = this._d(+x.dice.slice(1) || 6);
      o.total += n; desc = `Bardic Inspiration +${n}`;
      p.bardicInspiration = false; p.bardicFrom = null;
    } else if (x.homing){
      const n = this._d(x.homing);
      o.total += n; desc = `Homing Strikes +${n}`;
    } else if (x.ally){
      const w = this._order().find(y => y.id === x.ally.wid), wp = w ? this._partyOf(w) : null;
      const n = x.ally.plus || this._d(x.ally.die);
      o.total += n; desc = `${x.label} +${n}`;
      if (w && x.ally.react) w.reactionUsed = true;
      const pool = wp && x.ally.act.resource ? (wp.resources || []).find(r => r.name === x.ally.act.resource) : null;
      if (pool) pool.current = Math.max(0, (+pool.current || 0) - (+x.ally.act.amount || 1));
    } else {
      const n2 = this._d(20), keep = key === 'luck' ? Math.max(o.nat, n2) : n2;
      desc = `${x.label}: ${o.nat} → ${key === 'luck' ? o.nat + ' / ' + n2 + ', keeps ' + keep : n2}`;
      o.total = keep + (o.bonus || 0) + (o.total - o.nat - (o.bonus || 0));
      o.nat = keep; o.crit = keep >= (o.critAt || 20);
      if (key === 'luck'){ const r = (p.resources || []).find(y => y.name === 'Luck Points'); if (r) r.current = Math.max(0, (+r.current || 0) - 1); }
      else p.inspiration = false;
    }
    m.used.push(key);
    const hit = o.crit || (o.nat !== 1 && o.total >= ac);
    // (Homing Strikes' die is spent only on the hit it makes)
    if (x.homing){
      const pe = (p.resources || []).find(r => r && r.name === 'Psionic Energy');
      if (hit && pe){ pe.current = Math.max(0, (+pe.current || 0) - 1); desc += ' (a Psionic Energy die spent)'; }
      else if (!hit) desc += ' (the die isn’t spent)';
    }
    if (!hit){
      const txt = `<span class="miss">Still a miss</span> — ${esc(o.label)} vs ${esc(t.name)}: <strong>${o.total}</strong> <span class="dim">vs AC ${ac} · ${esc(desc)}</span>`;
      this._setResult(txt, true); this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(desc)}; still misses ${esc(t.name)} (${o.total} vs AC ${ac})`);
      save(); panelDefs.party?._render?.(); this._render();
      return;
    }
    // A critical from the new d20: the weapon's dice once more.
    if (o.crit){
      const a = (this._attacksFor(c) || []).find(y => y.name === o.label);
      const dm = a && /(\d*d\d+)/.exec(String(a.dmgText || ''));
      if (dm && o.parts && o.parts[0]){ const r = this._roll(dm[1]); o.parts[0].amt += r.total; o.detail = (o.detail ? o.detail + ' + ' : '') + 'crit ' + r.detail; }
    }
    o.dmg = (o.parts || []).reduce((n, y) => n + (y.amt || 0), 0);
    o.hit = true; o.queued = false; o.kind = 'hit';
    this._commit(o, `${desc}: ${was} → ${o.total}`);
    panelDefs.party?._render?.();
  },
  // ─── Cunning Strike (2024 rogue) ─────────────────────────────────────────
  // The effects the sheet lists (csCunningStrikes), each with what it does to
  // the target here: the save, the condition, how long. Trip needs a Large or
  // smaller target — a frost giant can't be tripped.
  _cunningFor(p, t, full){
    if (typeof csCunningStrikes !== 'function') return [];
    const list = csCunningStrikes(p); if (!list.length) return [];
    const dc = typeof csCunningDc === 'function' ? csCunningDc(p) : 10;
    const size = String((((this._entryOf(t) || {})._raw) || {}).size || t.size || 'Medium');
    const min10 = { kind: 'rounds', left: 10 };
    const fx = {
      'Poison':    { cond: 'Poisoned',    ability: 'Con', dur: min10, repeat: true },
      'Trip':      { cond: 'Prone',       ability: 'Dex' },
      'Terrify':   { cond: 'Frightened',  ability: 'Wis', dur: min10 },
      'Daze':      { cond: 'Dazed',       ability: 'Con', dur: { kind: 'end-next' } },
      'Knock Out': { cond: 'Unconscious', ability: 'Con', dur: min10, repeat: true },
      'Obscure':   { cond: 'Blinded',     ability: 'Dex', dur: { kind: 'end-next' } },
    };
    return list.map(x => {
      const big = x.name === 'Trip' && /huge|gargantuan/i.test(size);
      return Object.assign({}, x, { onHit: fx[x.name] ? Object.assign({ dc }, fx[x.name]) : null,
        ok: x.cost <= full && !big, why: big ? t.name + ' is ' + size + ' — too big to trip' : x.cost > full ? 'costs ' + x.cost + 'd6' : '' });
    });
  },
  _cunningChips(o){
    const on = new Set((o.picked || []).map(x => x.name));
    return '<span class="tv-cun"><span class="tv-cun-l">Cunning Strike' + (o.two ? ' (up to two)' : '') + ':</span>'
      + o.cun.map(x => `<button class="btn small tv-cun-x${on.has(x.name) ? ' on' : ''}${x.ok ? '' : ' tv-cant'}" data-tv="pcxcun" data-k="${esc(x.name)}" aria-pressed="${on.has(x.name)}"`
        + ` title="${esc(x.name + ' (−' + x.cost + 'd6): ' + x.text + (x.why ? ' — ' + x.why : ''))}"${x.ok || on.has(x.name) ? '' : ' disabled'}>${esc(x.name)} −${x.cost}d6</button>`).join('')
      + '</span>';
  },
  // Pick or drop an effect: one (two with Improved Cunning Strike), and never
  // more dice than the Sneak Attack has.
  _toggleCunning(name){
    const h = this._lastPcHit; if (!h) return;
    const o = this._pcExtraOptions(h).find(x => x.key === 'sa'); if (!o) return;
    const cur = (h.cun || []).slice(), i = cur.indexOf(name);
    if (i >= 0) cur.splice(i, 1);
    else {
      const x = o.cun.find(y => y.name === name); if (!x || !x.ok) return;
      if (cur.length >= (o.two ? 2 : 1)) cur.shift();
      cur.push(name);
      const full = o.full;
      while (cur.reduce((n, k) => n + ((o.cun.find(y => y.name === k) || {}).cost || 0), 0) > full && cur.length > 1) cur.shift();
      if (cur.reduce((n, k) => n + ((o.cun.find(y => y.name === k) || {}).cost || 0), 0) > full) return;
    }
    h.cun = cur; this._render();
  },
  _usePcExtra(key){
    const h = this._lastPcHit; if (!h || h.turn !== this._turnKey()) return;
    const o = this._pcExtraOptions(h).find(x => x.key === key); if (!o) return;
    if (o.ok === false && (key === 'hm' || key === 'hex' || o.smite || o.hitSpell)){ this._setResult(`<span class="dim">${esc(o.label)}: ${esc(o.why)}.</span>`, true); this._render(); return; }
    const c = this._order().find(x => x.id === h.atkId), t = this._order().find(x => x.id === h.tgtId), p = this._partyOf(c);
    if (!c || !t || typeof sktDamageRoll !== 'function') return;
    if (o.push){
      if (!o.ok) return;
      const B = this._bm(), tt = this._tokenFor(t), ct = this._tokenFor(c);
      const ft = B && tt && ct ? B.pushToken(tt.id, { x: ct.x, y: ct.y }, 10) : 0;
      h.used.push(key);
      const txt = `<strong>${esc(c.name)}</strong> — Push: <strong>${esc(t.name)}</strong> ${ft ? 'moved ' + ft + ' ft away' : 'couldn’t be moved (no room)'}`;
      this._setResult(txt, true); this._log.unshift(txt); this._render();
      return;
    }
    if (o.grab){
      h.used.push(key); c.onceTurn = Object.assign({}, c.onceTurn, { 'Punch and Grab': this._turnKey() });
      this._armed = t.id; this._grapple(c, 'grapple');
      return;
    }
    if (o.cleave){
      if (!o.ok) return;
      const t2 = this._order().find(x => x.id === this._armed);
      const ai = this._attacksFor(c).findIndex(x => x.name === h.label); if (!t2 || ai < 0) return;
      h.used.push(key); c.onceTurn = Object.assign({}, c.onceTurn, { Cleave: this._turnKey() });
      this._rollAttack(ai, { attacker: c, target: t2, mode: 0, cleave: true, label: h.label + ' (Cleave)' });
      return;
    }
    if (o.xall != null){ h.xall = o.xall; this._render(); return; }
    this._snapshot(`${c.name} · ${o.label} → ${t.name}`);
    if (o.pickT && p) p.spType = Object.assign({}, p.spType, { [o.label]: o.pickT });
    if (o.sweep || (/^mv:/.test(key) && this.MANEUVERS[o.label] && this.MANEUVERS[o.label].sweep)){
      const t2 = this._order().find(x => x.id === o.sweep); if (!o.ok || !t2) return;
      const r2 = sktDamageRoll(o.dice, false), b2 = t2.hp;
      if (r2.total) this._applyDamage(t2, [{ amt: r2.total, type: h.type || '' }], h.magical, false);
      const sp = (p.resources || []).find(x => x.name === o.res); if (sp) sp.current = Math.max(0, (+sp.current || 0) - 1);
      h.used.push(key);
      const tx = `<strong>${esc(c.name)}</strong> — Sweeping Attack: <strong>${r2.total}${h.type ? ' ' + esc(h.type) : ''}</strong> to <strong>${esc(t2.name)}</strong> <span class="dim">[${esc(r2.detail)}] · ${b2} → ${(this._order().find(x => x.id === t2.id) || t2).hp}${sp ? ' · Superiority Dice ' + sp.current + ' left' : ''}</span>`;
      this._setResult(tx, true); this._log.unshift(tx);
      save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
      return;
    }
    if (o.savage){
      const r2 = sktDamageRoll(h.wDice, h.crit, Object.assign({}, typeof csDamageOpts === 'function' && p ? csDamageOpts(p, { name: h.wName, props: h.props || [], spell: false }, false) : {}, { add: [] }));
      const gain = Math.max(0, r2.dice - h.wSum), before0 = t.hp;
      if (gain) this._applyDamage(t, [{ amt: gain, type: h.type || '' }], h.magical, h.crit);
      h.used.push(key); c.onceTurn = Object.assign({}, c.onceTurn, { [o.label]: this._turnKey() });
      const after0 = (this._order().find(x => x.id === t.id) || t).hp;
      const txt0 = `<strong>${esc(c.name)}</strong> — Savage Attacker: the dice again, ${r2.dice} against ${h.wSum} — `
        + (gain ? `the new roll: <strong>+${gain}</strong> to <strong>${esc(t.name)}</strong> <span class="dim">[${esc(r2.detail)}] · ${before0} → ${after0}</span>` : `the first roll stands <span class="dim">[${esc(r2.detail)}]</span>`);
      this._setResult(txt0, true); this._log.unshift(txt0);
      save(); panelDefs.combat?._render?.(); this._render();
      return;
    }
    const r = o.dice ? sktDamageRoll(o.dice + (o.type && !/[a-z]{3,}/i.test(o.dice) ? ' ' + o.type : ''), h.crit && !o.noCrit) : { total: 0, detail: (o.picked || []).length ? 'every die spent on Cunning Strike' : '', type: '' };
    const type = r.type || o.type || h.type || '';
    const before = t.hp;
    if (r.total) this._applyDamage(t, [{ amt: r.total, type }], h.magical || o.smite || o.hitSpell || key === 'hm' || key === 'hex', h.crit);
    const after = (this._order().find(x => x.id === t.id) || t).hp;
    h.used.push(key);
    if (o.once) c.onceTurn = Object.assign({}, c.onceTurn, { [o.label]: this._turnKey() });
    if (o.slot && p && p.sheet && p.sheet.spellSlots && p.sheet.spellSlots[o.slot]) p.sheet.spellSlots[o.slot].expended = (p.sheet.spellSlots[o.slot].expended || 0) + 1;
    // A Focus Point (or ki) spent.
    const pool = o.res && p ? (p.resources || []).find(x => x.name === o.res) : null;
    if (pool) pool.current = Math.max(0, (+pool.current || 0) - 1);
    // (the Bardic Inspiration die is gone once rolled)
    if (o.bardic && p){ p.bardicInspiration = false; p.bardicFrom = null; }
    // (2024: Divine Smite is a spell cast as a bonus action)
    if ((o.smite && this._edOf(c) !== '2014') || o.hitSpell) this._spend(c, 'bonusUsed');
    // Cunning Strike: a save-or-condition goes on the hit's queue (roll it
    // here, or take the table's roll); Withdraw and the like are said.
    const said = [];
    (o.picked || []).forEach(x => {
      if (x.onHit) this._queueOnHit({ onHit: x.onHit, target: t, attacker: c.name, attackerId: c.id, label: 'Cunning Strike (' + x.name + ')' });
      else said.push(x.name + ': ' + x.text);
    });
    // What it inflicts (Stunning Strike's save, Physician's Touch): the hit's queue.
    (o.queue || []).forEach(q => this._queueOnHit({ onHit: q, target: t, attacker: c.name, attackerId: c.id, label: o.label }));
    if (o.say) said.push(o.label + ': ' + o.say);
    // A spell the hit carried: its concentration, Blinding Smite's blindness,
    // Hail of Thorns' saves around the target (a cast spell's request).
    if (o.hitSpell && p){
      const hs = o.hitSpell, d = this.HIT_SPELLS[hs.name] || {}, C = panelDefs.combat;
      if (hs.conc){
        if (p.concentration && p.concentration !== hs.name) said.push(p.concentration + ' ends');
        p.concentration = hs.name; said.push('concentrating on ' + hs.name);
      }
      const live = this._order().find(x => x.id === t.id);
      if (d.blind && live && (live.hp || 0) > 0 && C && typeof C._inflictCond === 'function'){
        const got = C._inflictCond(live, { cond: 'Blinded', dur: { kind: 'rounds', left: 10 }, repeat: true }, hs.dc, 'con', c);
        said.push(got === 'immune' ? t.name + ' can’t be blinded' : t.name + ' is blinded — a DC ' + hs.dc + ' Con save at the end of each of its turns');
      }
      if (d.area){
        let sp = null;
        for (const ed of [this._edOf(c), '2024', '2014']){ const R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[ed]; sp = R ? sktRulesSpell(R, hs.name) : null; if (sp) break; }
        const rq = sp && typeof csSaveRequest === 'function' ? csSaveRequest(p, sp, hs.lvl) : null;
        if (rq) p.castReq = (p.castReq || []).slice(-2).concat([rq]);
      }
    }
    // (an Addle: no reaction left to take, in the tracker's terms)
    if (o.addle) t.reactionUsed = true;
    // Distracting Strike: someone else's next attack on it, before the
    // fighter's next turn.
    if (o.distract) t.distracted = { by: c.id, name: c.name };
    // Frost's Chill: its Speed 10 lower until the start of the goliath's next turn.
    if (o.slowT) t.slowed = { by: c.id };
    h.cun = [];
    const spent = pool ? ` · ${pool.name === 'Focus Points' ? '1 Focus Point' : /^Ki/.test(pool.name) ? '1 ki point' : 'a use of ' + pool.name} spent (${pool.current} left)` : '';
    if (!o.dice && !(o.picked || []).length){
      const txt0 = `<strong>${esc(c.name)}</strong> — ${esc(o.label)} → <strong>${esc(t.name)}</strong><span class="dim">${esc(spent)}</span>` + said.map(x => ` <span class="tv-dmg-note">${esc(x)}</span>`).join('');
      this._setResult(txt0, true); this._log.unshift(txt0);
      save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
      return;
    }
    const txt = `<strong>${esc(c.name)}</strong> — ${esc(o.label)}${(o.picked || []).map(x => ' + ' + esc(x.name)).join('')}: <strong>${r.total}${type ? ' ' + esc(type) : ''}</strong> to <strong>${esc(t.name)}</strong>`
      + ` <span class="dim">[${esc(r.detail)}]${h.crit ? ' (crit)' : ''} · ${before} → ${after}${o.slot ? ' · a ' + ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'][o.slot] + '-level slot spent' : ''}${esc(spent)}</span>`
      + said.map(x => ` <span class="tv-dmg-note">${esc(x)}</span>`).join('');
    this._setResult(txt, true); this._log.unshift(txt);
    save(); panelDefs.combat?._render?.(); panelDefs.party?._render?.(); this._render();
  },
  // The edition a creature plays by: a character's build, otherwise the
  // campaign's.
  _edOf(c){
    const p = c && c.isPC ? this._partyOf(c) : null;
    return p ? ((p.build && p.build.edition) || p.rules || '2024') : ((state.settings && state.settings.builderEdition) || '2024');
  },
  _passivePerception(o){
    if (o.isPC){
      const p = this._partyOf(o) || {}, sh = p.sheet || {};
      let v = p.pp ?? sh.passivePerception ?? (typeof csSkillVal === 'function' && csSkillVal(sh, 'perception') != null ? 10 + (+csSkillVal(sh, 'perception') || 0) : null);
      if (v == null || isNaN(+v)) return null;
      // In Wild Shape the beast's Perception, if it is the better.
      const W = typeof sktWildStats === 'function' ? sktWildStats(p) : null;
      if (W) v = 10 + W.skill('perception', +v - 10);
      // −5 with disadvantage on the check (Poisoned, Frightened), +5 with
      // advantage — the rule for a passive score, as the party card shows it.
      // A poisoned character's full score set the 2014 Hide DC.
      const s = typeof sktPassive === 'function' ? sktPassive(p, 'perception') : null;
      return +v + ((s && s.adj) || 0);
    }
    const sn = ((this._entryOf(o) || {})._raw || {}).senses;
    const v = sn && typeof sn === 'object' ? sn.passive_perception : (/passive Perception (\d+)/i.exec(String(sn || '')) || [])[1];
    return v == null || isNaN(+v) ? null : +v;
  },
  _stealthBonus(c){ return this._skillBonus(c, 'stealth', 'dex'); },
  // A creature's bonus with a skill: the sheet's, or the stat block's
  // proficiency, otherwise the ability's modifier.
  _skillBonus(c, skill, ab){
    const md = s => Math.floor(((+s || 10) - 10) / 2);
    const AB = { str: 'strength', dex: 'dexterity', con: 'constitution', int: 'intelligence', wis: 'wisdom', cha: 'charisma' };
    if (c.isPC){
      const p = this._partyOf(c) || {}, sh = p.sheet || {};
      const v = typeof csSkillVal === 'function' ? csSkillVal(sh, skill) : null;
      // In Wild Shape, on the beast's STR, DEX and CON (or its own bonus, if higher).
      const W = typeof sktWildStats === 'function' ? sktWildStats(p) : null;
      if (v != null && !isNaN(+v)) return W ? W.skill(skill, +v) : +v;
      return md((W ? W.ab : p.abilities || {})[ab]);
    }
    const raw = (this._entryOf(c) || {})._raw || {};
    const want = 'skill: ' + skill;
    const prof = (raw.proficiencies || []).find(x => x && x.proficiency && String(x.proficiency.name).toLowerCase() === want);
    return prof ? +prof.value || 0 : md(raw[AB[ab]]);
  },
  // One ability check, rolled here with what applies to it: a character's
  // sheet effects (poisoned, exhaustion, Rage…), a monster's poisoned or
  // frightened. → { total, detail }
  // Reliable Talent (a rogue's): a check with a skill it's proficient in
  // treats a d20 under 10 as a 10. The sheet's roller did; a grapple contest,
  // a Hide or a check rolled here didn't.
  _reliable(c, skill, nat){
    const p = c && c.isPC ? this._partyOf(c) : null, sh = (p && p.sheet) || {};
    if (nat >= 10 || !skill || !(sh.featureList || []).some(f => f && f.name === 'Reliable Talent' && !f.info)) return nat;
    return typeof csSkillProf === 'function' && csSkillProf(sh, String(skill).toLowerCase().replace(/\s+/g, '_')) ? 10 : nat;
  },
  _rollCheck(c, skill, bonus){
    const p = c.isPC ? this._partyOf(c) : null;
    const sg = n => (n < 0 ? '−' : '+') + Math.abs(n);
    const ex = !p && typeof sktMonsterExh === 'function' ? sktMonsterExh(c, 'check') : { bonus: 0, dis: false };
    const fx = p && typeof csRollEffects === 'function' ? csRollEffects(p, 'check:' + skill)
      : { adv: skill === 'athletics' && this._hasCond(c, 'enlarged') ? ['Enlarge'] : [], dis: ['poisoned', 'frightened', 'haunted', 'scalded'].concat(skill === 'athletics' ? ['enfeebled', 'reduced'] : []).filter(n => this._hasCond(c, n)).concat((cu => cu && cu.curse === (skill === 'athletics' ? 'str' : /^(acrobatics|stealth|sleight_of_hand)$/.test(skill) ? 'dex' : '-') ? ['cursed'] : [])(sktCurseOf(c))).concat(ex.dis ? ['exhaustion'] : [], (av => av ? [av.name] : [])(((state.combatants || []).find(x => x.id === c.id) || c).averse), (ls => ls && ls.checks && this._inBrightLight(c) ? ['light sensitivity'] : [])(this._lightSensitive(c)), state.combatSunlight && (this._sunHyper(c) || {}).dis ? ['sunlight'] : []), bonus: ex.bonus };
    const mode = fx.adv.length && !fx.dis.length ? 1 : fx.dis.length && !fx.adv.length ? -1 : 0;
    const a = sktD20Lucky(c, n => this._d(n)), b = mode ? sktD20Lucky(c, n => this._d(n)) : null;
    const rolled = b == null ? a : mode > 0 ? Math.max(a, b) : Math.min(a, b), nat = this._reliable(c, skill, rolled);
    // Dice the sheet adds to this check (Hunter's Intuition's d4 to
    // Perception): the sheet's own roll added them, one here didn't.
    const tags = typeof csRollTags === 'function' ? csRollTags('check:' + skill) : [];
    const dice = p ? ((((p.sheet || {}).rollDice) || []).filter(x => x && (x.on || []).some(t => tags.includes(t))).map(x => ({ label: x.label, n: this._d(+x.die || 4) }))) : [];
    const dsum = dice.reduce((s, x) => s + x.n, 0);
    return { total: nat + bonus + (fx.bonus || 0) + dsum,
      detail: 'd20 ' + (b == null ? a : a + '/' + b) + (nat !== rolled ? ' → 10 (Reliable Talent)' : '') + ' ' + sg(bonus) + (fx.bonus ? ' ' + sg(fx.bonus) : '')
        + dice.map(x => ' + ' + x.n + ' (' + x.label + ')').join('')
        + (mode ? ' (' + (mode > 0 ? 'advantage: ' + fx.adv.join(', ') : 'disadvantage: ' + fx.dis.join(', ')) + ')' : '') };
  },

  // Grapple and Shove: one of the attacks of the Attack action (2024: an
  // Unarmed Strike's options). The target can be no more than one size larger
  // than the attacker, and within its reach. 2024 — it makes a Strength or
  // Dexterity save (its choice: the better) against 8 + the attacker's
  // Strength modifier + proficiency bonus; 2014 — the attacker's Athletics
  // against its Athletics or Acrobatics, and a tie leaves things as they
  // were. Lost: grappled by the attacker (2024: escape DC the same), knocked
  // prone, or pushed 5 ft away. A character's roll is the player's, typed in,
  // or rolled here. `typed`: { a, d } totals, or { roll: true }.
  async _grapple(c, kind, typed){
    if (!c) return false;
    const t = this._order().find(x => x.id === this._armed);
    const verb = kind === 'grapple' ? 'grapple' : 'shove';
    const no = msg => { this._setResult(msg, true); this._render(); return false; };
    if (!t || t.id === c.id) return no('<span class="dim">Pick the creature to ' + verb + ' on the right first.</span>');
    if (typeof sktSizeRank === 'function' && sktSizeRank(t) - sktSizeRank(c) > 1)
      return no(`<strong>${esc(t.name)}</strong> is too big for ${esc(c.name)} to ${verb} &mdash; more than one size larger.`);
    const ft = this._ftBetween(c, t), reach = this._reachOf(c);
    if (ft != null && ft > reach) return no(`<strong>${esc(t.name)}</strong> is ${ft} ft away &mdash; out of ${esc(c.name)}&rsquo;s reach (${reach} ft).`);
    if (kind === 'grapple' && t.grappledBy && t.grappledBy.id === c.id && this._hasCond(t, 'grappled'))
      return no(`${esc(c.name)} already has hold of <strong>${esc(t.name)}</strong>.`);
    if (this._charmBlocks(c, t)) return false;
    const C = panelDefs.combat, ed = this._edOf(c), roll = !!(typed && typed.roll);
    const sg = n => (n < 0 ? '−' : '+') + Math.abs(n);
    const what = kind === 'grapple' ? 'grapple' : kind === 'prone' ? 'shove prone' : 'shove away';
    const ask = async (who, msg, label) => {
      if (roll || !who.isPC || typeof showConfirm !== 'function') return null;
      const v = await showConfirm(msg, { title: kind === 'grapple' ? 'Grapple' : 'Shove', confirmLabel: 'Go', input: { label, min: -10, max: 60 } });
      return v === false ? false : typeof v === 'number' ? v : null;
    };
    let win, line, escape = null;
    if (ed === '2014'){
      const ab = this._skillBonus(c, 'athletics', 'str');
      const tAth = this._skillBonus(t, 'athletics', 'str'), tAcr = this._skillBonus(t, 'acrobatics', 'dex');
      const tSk = tAcr > tAth ? 'Acrobatics' : 'Athletics', tb = Math.max(tAth, tAcr);
      let a = typed && typeof typed.a === 'number' ? typed.a : null, d = typed && typeof typed.d === 'number' ? typed.d : null, ad = '', dd = '';
      if (a == null){ const v = await ask(c, c.name + ' tries to ' + what + ' ' + t.name + ': an Athletics check.', 'Their Athletics total (blank: roll ' + sg(ab) + ')'); if (v === false) return false; a = v; }
      if (d == null){ const v = await ask(t, t.name + ' resists ' + c.name + '’s ' + verb + ': Athletics or Acrobatics.', 'Their ' + tSk + ' total (blank: roll ' + sg(tb) + ')'); if (v === false) return false; d = v; }
      if (a == null){ const r = this._rollCheck(c, 'athletics', ab); a = r.total; ad = r.detail; }
      if (d == null){ const r = this._rollCheck(t, tSk.toLowerCase(), tb); d = r.total; dd = r.detail; }
      win = a > d;
      line = `Athletics <strong>${a}</strong>${ad ? ` <span class="dim">(${esc(ad)})</span>` : ''} vs ${esc(t.name)}&rsquo;s ${tSk} <strong>${d}</strong>${dd ? ` <span class="dim">(${esc(dd)})</span>` : ''}${a === d ? ' &mdash; a tie leaves things as they were' : ''}`;
    } else {
      const md = n => Math.floor(((+n || 10) - 10) / 2);
      let str, pb;
      if (c.isPC){
        const p = this._partyOf(c) || {}; str = md((p.abilities || {}).str); pb = +((p.sheet || {}).profBonus) || this._pb(p.level || 1);
        // A 2024 monk's Martial Arts: "you can use your Dexterity modifier
        // instead of your Strength modifier to determine the save DC" of a
        // Grapple or Shove. Creambak's was 8 − 1 + 3 = 10, not 14.
        if (((p.sheet || {}).featureList || []).some(f => f && f.name === 'Martial Arts' && !f.info)) str = Math.max(str, md((p.abilities || {}).dex));
      }
      else { const e = this._entryOf(c) || {}, raw = e._raw || {}; str = md(raw.strength); pb = +raw.proficiency_bonus || (typeof sktPbForCR === 'function' ? sktPbForCR(raw.challenge_rating != null ? raw.challenge_rating : e._cr) : 2); }
      const dc = 8 + str + pb; escape = dc;
      const sb = C.saveBonus(t, 'str'), db = C.saveBonus(t, 'dex'), sab = db > sb ? 'DEX' : 'STR';
      let total = typed && typeof typed.d === 'number' ? typed.d : null, detail = '', auto = '';
      if (total == null){ const v = await ask(t, c.name + ' tries to ' + what + ' ' + t.name + ': a Strength or Dexterity save, DC ' + dc + '.', 'Their save total (blank: roll ' + sab + ' ' + sg(Math.max(sb, db)) + ')'); if (v === false) return false; total = v; }
      if (total == null){ const r = C.rollSave(t, sab, dc, {}); auto = r.auto || ''; total = r.total; detail = r.detail; }
      win = auto ? true : total < dc;
      line = `${esc(t.name)}&rsquo;s ${sab} save ${auto ? esc(detail) : `<strong>${total}</strong>${detail ? ` <span class="dim">(${esc(detail)})</span>` : ''}`} vs DC ${dc}`;
    }
    this._snapshot(`${c.name} · ${kind === 'grapple' ? 'Grapple' : 'Shove'} → ${t.name}`);
    // (a Bonus Action's shove — Shield Master's — spends that instead)
    this._spend(c, this._forceBonus ? 'bonusUsed' : 'actionUsed');
    let out = '';
    if (win){
      if (kind === 'push'){
        const B = this._bm(), tt = this._tokenFor(t), ct = this._tokenFor(c);
        const moved = B && B._body && tt && ct && typeof B.pushToken === 'function' ? B.pushToken(tt.id, { x: ct.x, y: ct.y }, 5, true) : 0;
        out = moved ? 'pushed ' + moved + ' ft away' : 'pushed 5 ft away (move its token)';
      } else {
        const cond = kind === 'grapple' ? 'Grappled' : 'Prone';
        const got = C._inflictCond(t, { cond }, null, null, c);
        const now = state.combatants.find(x => x.id === t.id);
        if (got === 'immune') out = 'immune to being ' + cond.toLowerCase();
        else {
          if (cond === 'Grappled' && now) now.grappledBy = { id: c.id, name: c.name, escape };
          out = got === 'had' && cond === 'Prone' ? 'already prone' : cond === 'Grappled' ? 'grappled' + (escape ? ' (escape DC ' + escape + ')' : '') : 'knocked prone';
        }
      }
    }
    const txt = `<strong>${esc(c.name)}</strong> tries to ${what.replace('shove', 'shove <strong>' + esc(t.name) + '</strong>').replace('grapple', 'grapple <strong>' + esc(t.name) + '</strong>')} &mdash; ${line} &mdash; ${win ? out : kind === 'grapple' ? 'it slips the grip' : 'it holds its ground'}.`;
    this._setResult(txt, true);
    this._log.unshift(`<strong>${esc(c.name)}</strong> &mdash; ${kind === 'grapple' ? 'Grapple' : 'Shove'} ${esc(t.name)}: ${win ? esc(out.replace(/ \(.*\)$/, '')) : 'failed'}`);
    save(); C._render?.(); if (t.isPC || c.isPC) panelDefs.party?._render?.(); this._render();
    return win;
  },

  // Escaping a grapple: the action, and an Athletics or Acrobatics check
  // (whichever is better) against the grapple's escape DC. A 2014 grapple
  // with no DC written is a contest with the grappler's Athletics, which the
  // grappler wins on a tie. Made, it ends the grapple and whatever came with
  // it (a constrictor's restrained). A character's total is the player's,
  // typed in, or rolled here.
  async _escape(c, typed){
    if (!this._hasCond(c, 'grappled')) return false;
    const gb = c.grappledBy || null;
    const g = gb ? this._order().find(o => o.id === gb.id) : null;
    const ath = this._skillBonus(c, 'athletics', 'str'), acr = this._skillBonus(c, 'acrobatics', 'dex');
    const skill = acr > ath ? 'acrobatics' : 'athletics', bonus = Math.max(ath, acr);
    const sk = skill === 'acrobatics' ? 'Acrobatics' : 'Athletics';
    const sg = n => (n < 0 ? '−' : '+') + Math.abs(n);
    let dc = gb && gb.escape ? +gb.escape : null, dcWhy = dc ? 'escape DC ' + dc : '', contest = false;
    if (dc == null && g && this._edOf(c) === '2014'){
      const r = this._rollCheck(g, 'athletics', this._skillBonus(g, 'athletics', 'str'));
      dc = r.total + 1; contest = true;
      dcWhy = g.name + '’s Athletics ' + r.total + ' (' + r.detail + ')';
    }
    if (dc == null && typeof showConfirm === 'function'){
      const v = await showConfirm('The grapple’s escape DC?', { title: 'Escape', confirmLabel: 'Next',
        input: { label: 'Escape DC (blank: roll the check and judge it yourself)', min: 1, max: 40 } });
      if (v === false) return false;
      if (typeof v === 'number'){ dc = v; dcWhy = 'escape DC ' + v; }
    }
    let total = typeof typed === 'number' ? typed : null, detail = '';
    if (total == null && c.isPC && typeof showConfirm === 'function' && typed !== 'roll'){
      const v = await showConfirm(c.name + ' tries to escape' + (g ? ' ' + g.name + '’s grapple' : ' the grapple') + '. Athletics or Acrobatics'
        + (dcWhy ? ' against ' + dcWhy : '') + '.',
        { title: 'Escape', confirmLabel: 'Escape', input: { label: 'Their check total (blank: roll ' + sk + ' ' + sg(bonus) + ')', min: -10, max: 60 } });
      if (v === false) return false;
      if (typeof v === 'number') total = v;
    }
    this._snapshot(`${c.name} · Escape`);
    this._spend(c, 'actionUsed');
    if (total == null){ const r = this._rollCheck(c, skill, bonus); total = r.total; detail = sk + ' ' + r.detail; }
    const made = dc != null && total >= dc;
    if (made){
      const drop = ['grappled'].concat(gb && gb.also ? [String(gb.also).toLowerCase()] : []);
      const i = state.combatants.indexOf(c);
      const timers = Object.assign({}, c.condTimers);
      (c.conditions || []).forEach(x => { if (drop.includes(String(x).toLowerCase())) delete timers[x]; });
      c.conditions = (c.conditions || []).filter(x => !drop.includes(String(x).toLowerCase()));
      c.condTimers = Object.keys(timers).length ? timers : undefined;
      c.grappledBy = null;
    }
    const sum = `Escape: ${total}${dc != null ? ' vs ' + (contest ? dc - 1 : dc) : ''}`;
    this._setResult(`<strong>${esc(c.name)}</strong> tries to <strong>escape</strong>${g ? ' ' + esc(g.name) + '&rsquo;s grapple' : ''} — `
      + `<strong>${total}</strong>${detail ? ` <span class="dim">(${esc(detail)})</span>` : ''}`
      + (dcWhy ? ` vs ${esc(dcWhy)}` : '') + ' — '
      + (dc == null ? 'the DM judges it.' : made ? 'free' + (gb && gb.also ? ', and no longer ' + esc(String(gb.also).toLowerCase()) : '') + '.' : 'still held.'), true);
    this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(sum)}, ${dc == null ? 'judged by the DM' : made ? 'escapes' : 'still grappled'}`);
    save(); panelDefs.combat?._render?.(); if (c.isPC) panelDefs.party?._render?.(); this._render();
    return made;
  },

  // Monster bonus actions, straight from the stat block. 543 of the 4,454
  // creatures in the loaded bestiary have them; a PC's live on their sheet and
  // there is nothing to derive, so the manual row covers those.
  _bonusActionsFor(c){
    if (c.isPC) return [];
    const raw = (this._entryOf(c) || {})._raw;
    // (2014 kept one in its traits: an orc's Aggressive, "As a bonus action,
    // the orc can move up to its speed toward a hostile creature that it can
    // see" — 17 stat blocks, the orcs among them. It had no button.)
    // (and a gnoll's Rampage, "the gnoll can take a bonus action to move up
    // to half its speed and make a bite attack" — 13 more)
    const tr = this._rawList(raw, ['special_abilities', 'trait']).filter(t => /^As a bonus action, [^.]*?\bcan move up to (?:its|their) speed toward\b|\bcan take a bonus action to move up to half (?:its|his|her|their) speed and make\b/i.test(String(t.text || '')));
    // A pounce's follow-up, the turn its charge is pressed: "If the target is
    // prone, the lion can make one bite attack against it as a bonus action"
    // (an allosaurus's, an elephant's Stomp, a gorgon's hooves — 25 of them).
    const pc = this._pounceOf(c);
    const po = pc && c.charged && c.charged.turn === this._turnKey()
      ? [{ name: pc.name + ' (' + pc.trait + ')', text: 'If the target is prone, ' + pc.follow + '.', pounceAi: pc.ai }] : [];
    return this._rawList(raw, ['bonus_actions', 'bonus']).concat(tr, po);
  },
  _pounceOf(c){
    const ch = this._chargeAttacks(c).map(a => a.charge).find(x => x && x.follow);
    // (a warhorse's "can make another attack with its hooves"; a felidar's
    // "one claw attack" is its Claws)
    const m = ch && (/\bmake (?:one|another) ([\w ]+?) attack against it as a bonus action\b/i.exec(ch.follow) || /\bmake (?:one|another) attack with (?:its|his|her|their) ([\w ]+?) against it as a bonus action\b/i.exec(ch.follow));
    if (!m) return null;
    const bare = n => String(n || '').toLowerCase().replace(/\s*\(.*$/, '').trim();
    const L = this._attacksFor(c), w = bare(m[1]);
    const ai = L.findIndex(x => x && !x.pc && (bare(x.name) === w || bare(x.name) === w + 's'));
    return ai < 0 ? null : { ai, name: L[ai].name.replace(/\s*\(.*$/, ''), trait: ch.trait || 'Pounce', follow: ch.follow };
  },
  _renderBonusActions(c){
    const list = this._bonusActionsFor(c);
    // A goblin's Nimble Escape, a monster's Cunning Action: the Disengage,
    // Hide or Dash it takes as its bonus action, a button each. Only "Other
    // actions" had them, and there a Hide before its attack spent the
    // Action; 2024's "Nimble Escape" button spent the Bonus Action and hid
    // no one. (a bonus action that is only that: its buttons, in its place)
    const std = c.isPC ? [] : this._bonusStd(c);
    const only = a => std.length && /^[^.]*\btakes the (?:(?:Dash|Disengage|Dodge|Hide)(?: action)?(?:,? (?:or|and) (?:the )?)?)+ action\.?$/i.test(String(a.text || '').trim());
    const rows = list.map((a, i) => ({ a, i })).filter(x => !only(x.a));
    if (!rows.length && !std.length) return '';
    const src = (list.find(a => only(a)) || this._rawList((this._entryOf(c) || {})._raw, ['special_abilities', 'trait']).find(t => /\btake the ([^.]*?) action as a bonus action/i.test(t.text)) || {}).name || 'Bonus Action';
    return `<div class="tv-multi bonus">
      <span class="tv-multi-tag">Bonus</span>
      ${rows.map(({ a, i }) => { const rc = this._bonusRecharging(c, a), out = this._bonusUsesLeft(c, a) === 0, off = rc || out; return `<button class="btn" data-tv="bonusact" data-ai="${i}" ${off ? 'disabled' : ''}
          title="${esc((rc ? 'Not recharged yet. ' : out ? 'None left today. ' : '') + a.text)}">${esc(a.name)}</button>`; }).join('')}
      ${std.map(n => `<button class="btn" data-tv="bonusstd" data-a="${n}" ${c.bonusUsed ? 'disabled' : ''} title="${esc(src)}: the ${n} action as its bonus action">${n}</button>`).join('')}
    </div>`;
  },
  // A bonus action with a recharge (a frost giant's War Cry, 5–6) that has
  // been used and not rolled back yet. It could be used every turn.
  // A stat block's Reckless (the 2014 berserker's, a minotaur's).
  _recklessTrait(c){ return !!this._traitText(c, /^Reckless\b/i); },
  // Its attacks a charge improves (a parsed `charge`).
  _chargeAttacks(c){ return this._attacksFor(c).filter(a => !a.pc && a.charge); },
  // "(2/Day)" on a bonus action — a 2024 gnoll's Rampage, a lunar dragon's
  // Phase, a star priest's Starlight Step (76 of them): how many are left
  // today, null when it has no count. Nothing counted them.
  _bonusUsesLeft(c, a){ const m = /\((\d+)\/Day\)/i.exec(String((a && a.name) || '')); return m ? Math.max(0, +m[1] - (+(((c && c.usesSpent) || {})[a.name]) || 0)) : null; },
  // Rampage: "moves up to half its speed and makes one Bite attack" — the
  // entry, the attack it makes (its index), and what sets it off: 2014, it
  // dropped a creature to 0 with a melee attack; 2024, it hurt one already
  // Bloodied.
  _rampageOf(c){
    const a = this._bonusActionsFor(c).find(x => /\bmoves? up to half (?:its|his|her|their) speed\b/i.test(String(x.text || '')) && /\bmakes? (?:a|an|one) [^.]+? attack\b|\bmake an attack with (?:its|his|her|their) \w+/i.test(String(x.text || '')));
    if (!a) return null;
    const tx = String(a.text || '');
    const m = /\bmakes? (?:a|an|one) ([^.]+?) attack\b/i.exec(tx) || /\bmake an attack with (?:its|his|her|their) (\w+)/i.exec(tx);
    const want = m ? m[1].toLowerCase().trim() : '';
    const L = this._attacksFor(c);
    const ai = want ? L.findIndex(x => x && !x.ranged && String(x.name || '').toLowerCase().replace(/\s*\(.*$/, '').trim() === want) : -1;
    return { a, ai, want, when: /\bBloodied\b/i.test(tx) ? 'bloodied' : 'drop' };
  },
  // A hit that sets its Rampage off: said on the hit, with the button to
  // press. It was only read.
  // ─── A creature that splits ──────────────────────────────────────────────
  // A black pudding's or an ochre jelly's Split (2024: Separate), a large
  // fractine's: subjected to the damage it names (lightning or slashing —
  // even immune to it), or (2024) Bloodied, while big enough and with the hit
  // points left, it becomes two creatures one size smaller, the hit points
  // halved (rounded down). Nothing said so: Ulrick's greataxe hit the pudding
  // and it stayed one.  → { name, types, bloodied, min, sizes } or null
  _splitOf(t){
    const C = panelDefs.combat; if (!t || t.isPC || !C || typeof C.statBlockFor !== 'function') return null;
    const e = C.statBlockFor(t), raw = e && (e._raw || e); if (!raw) return null;
    const txt = x => String((x && (x.desc || x.text || [].concat(x.entries || []).filter(y => typeof y === 'string').join(' '))) || '')
      .replace(/\{@\w+ ([^}|]*)[^}]*\}/g, '$1').replace(/\{@\w+\}/g, ' ').replace(/\s+/g, ' ');
    for (const x of [].concat(raw.reaction || [], raw.reactions || [], raw.trait || [], raw.special_abilities || [])){
      const d = txt(x), k = d.search(/\bsplits? into two\b/i); if (k < 0) continue;
      const trig = d.slice(0, k), SZ = this._SIZES;
      const m = /\bat least (\d+) hit points\b|\b(\d+)\+ hit points\b/i.exec(trig);
      const up = /\b(tiny|small|medium|large|huge) or larger\b/i.exec(trig);
      return { name: String(x.name || 'Split').replace(/\s*\(.*$/, ''),
        types: (trig.match(new RegExp('\\b(?:' + SKT_DMG_TYPE_RE.source + ')\\b', 'gi')) || []).map(s => s.toLowerCase()),
        bloodied: /\bbecomes bloodied\b/i.test(trig), min: m ? +(m[1] || m[2]) : 10,
        sizes: up ? SZ.slice(SZ.indexOf(up[1].toLowerCase())) : [...new Set((trig.match(/\b(?:tiny|small|medium|large|huge|gargantuan)\b/gi) || []).map(s => s.toLowerCase()))] };
    }
    return null;
  },
  _SIZES: ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'],
  // A creature's size as a word: its own (a split pudding is smaller than its
  // stat block), else the stat block's — "L" or "Large".
  _sizeWord(t){
    const w = s => { const v = String(s || '').trim().toLowerCase().split(/[\s,/]+/)[0]; return this._SIZES.find(z => z === v || z[0] === v) || ''; };
    if (!t) return '';
    if (t.isPC) return w(((this._partyOf(t) || {}).sheet || {}).size) || 'medium';
    return w(t.size) || w(((this._entryOf(t) || {})._raw || {}).size) || 'medium';
  },
  // After a hit: offered (its reaction), not done — the DM's call.
  _splitHint(o, t, before, after){
    const sp = this._splitOf(t); if (!sp || !(after > 0) || after < sp.min || t.reactionUsed) return;
    const sz = this._sizeWord(t); if (sz === 'tiny' || (sp.sizes.length && !sp.sizes.includes(sz))) return;
    const dealt = (o.parts && o.parts.length ? o.parts.map(p => p.type) : [o.type]).map(s => String(s || '').toLowerCase());
    const ty = dealt.find(x => sp.types.includes(x));
    const blood = sp.bloodied && before * 2 > (+t.hpMax || 0) && after * 2 <= (+t.hpMax || 0);
    if (!ty && !blood) return;
    (this._splits = (this._splits || []).filter(x => x.tid !== t.id)).push({ tid: t.id, name: sp.name, why: ty ? ty + ' damage' : 'Bloodied', turn: this._turnKey() });
  },
  _renderSplits(){
    const list = (this._splits || []).filter(x => x.turn === this._turnKey() && this._order().some(c => c.id === x.tid));
    return list.map(x => {
      const t = this._order().find(c => c.id === x.tid), n = Math.floor((+t.hp || 0) / 2);
      const to0 = this._SIZES[Math.max(0, this._SIZES.indexOf(this._sizeWord(t)) - 1)], to = to0[0].toUpperCase() + to0.slice(1);
      return `<div class="tv-onhit tv-split"><span class="tv-onhit-l"><b>${esc(t.name)}</b> ${x.why === 'Bloodied' ? 'is Bloodied' : 'took ' + esc(x.why)}: ${esc(x.name)} — it can split into two ${esc(to)} creatures of ${n} HP each <span class="dim">(its reaction)</span></span>
        <button class="btn" data-tv="split" data-id="${esc(t.id)}" title="Two of it, ${esc(to)}, ${n} hit points each, on the same initiative">Split</button>
        <button class="tv-manual-x" data-tv="splitx" data-id="${esc(t.id)}" title="It doesn&rsquo;t split" aria-label="Dismiss">✕</button></div>`;
    }).join('');
  },
  // A black pudding's Corrosive Form, a gray ooze's or a rust monster's:
  // "Any nonmagical weapon made of metal [or wood] that hits the pudding
  // corrodes. After dealing damage, the weapon takes a permanent and
  // cumulative −1 penalty to damage rolls. If its penalty drops to −5, the
  // weapon is destroyed." → { name, wood: true when wood corrodes too }
  _corrodeOf(t){
    const raw = (this._entryOf(t) || {})._raw;
    const tr = this._rawList(raw, ['special_abilities', 'trait']).find(x => /\bnonmagical weapon\b[^.]*\bthat hits\b[^.]*\bcorrodes\b/i.test(String(x.text || '')) && /penalty to damage rolls/i.test(String(x.text || '')));
    if (!tr) return null;
    const m = /\bnonmagical weapon(?: made of ([\w ]+?))? that hits\b/i.exec(tr.text);
    return { name: tr.name, metal: !!(m && m[1]), wood: !m || !m[1] || /\bwood\b/i.test(m[1]) };
  },
  // Weapons not of metal (a club's wood, a whip's leather), and not of wood.
  _CORR_NOMETAL: ['club', 'greatclub', 'quarterstaff', 'whip', 'sling', 'net', 'blowgun'],
  _CORR_NOWOOD: ['whip', 'sling', 'net'],
  // A character's weapon (from their inventory) hit it: the offer to corrode
  // it. A magic one doesn't; a bow's arrows are ammunition, not it (a thrown
  // handaxe is the weapon itself).
  _corrodeHint(o, t){
    if (!o || !o.hit || o.spellAtk || (o.ranged && !o.thrown) || !t) return;
    const co = this._corrodeOf(t); if (!co) return;
    const c = this._order().find(x => x.id === o.attackerId); if (!c || !c.isPC) return;
    const p = this._partyOf(c), items = (p && p.build && p.build.items) || [];
    const base = String(o.label || '').replace(/\s*\([^)]*\)/g, '').replace(/\s+damage$/i, '').trim().toLowerCase();
    const k = items.findIndex(m => m && m.equipped !== false && !m.destroyed && String(m.name || '').toLowerCase() === base);
    const m = items[k]; if (!m) return;
    const kind = String(m.base || m.name || '').toLowerCase();
    const st = m.stats || {}, R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[(p.build.edition || p.rules || '2024')];
    const bi = R && R.items && R.items[kind];
    if (/^R(\||$)/.test(String(st.type || (bi && bi.type) || ''))) return;
    if (o.magical || (m.rarity && !/^(none|mundane)$/i.test(String(m.rarity))) || m.bonusWeapon || m.bonusWeaponAttack || m.bonusWeaponDamage) return;
    if (this._CORR_NOMETAL.includes(kind) && (!co.wood || this._CORR_NOWOOD.includes(kind))) return;
    const key = p.id + '|' + k, list = (this._corrodes = (this._corrodes || []).filter(x => x.turn === this._turnKey()));
    const had = list.find(x => x.key === key);
    if (had) had.n++; else list.push({ key, pid: p.id, k, item: m.name, who: c.name, tname: t.name, trait: co.name, n: 1, turn: this._turnKey() });
  },
  _renderCorrodes(){
    const list = (this._corrodes || []).filter(x => x.turn === this._turnKey());
    return list.map(x => {
      const p = (state.party || []).find(q => q.id === x.pid), m = p && p.build && (p.build.items || [])[x.k];
      if (!m) return '';
      const now = (+m.corroded || 0) + x.n, gone = now >= 5;
      return `<div class="tv-onhit tv-corrode"><span class="tv-onhit-l"><b>${esc(x.who)}</b>’s ${esc(x.item)} corrodes${x.n > 1 ? ' ×' + x.n : ''} <span class="dim">(${esc(x.tname)}’s ${esc(x.trait)})</span>: ${gone ? 'its penalty reaches −5 — <b>destroyed</b>' : 'a permanent −' + x.n + ' to its damage rolls, −' + now + ' in all'}</span>
        <button class="btn" data-tv="corrode" data-k="${esc(x.key)}" title="${gone ? 'The weapon is destroyed (taken off, kept in the inventory as destroyed)' : 'On the character’s sheet: its damage ' + '−' + now}">Corrode</button>
        <button class="tv-manual-x" data-tv="corrodex" data-k="${esc(x.key)}" title="It doesn&rsquo;t corrode (magic, or not metal)" aria-label="Dismiss">✕</button></div>`;
    }).join('');
  },
  _corrodeAct(key, go){
    const x = (this._corrodes || []).find(y => y.key === key);
    this._corrodes = (this._corrodes || []).filter(y => y.key !== key);
    const i = (state.party || []).findIndex(q => q && x && q.id === x.pid);
    if (!go || !x || i < 0){ this._render(); return; }
    const run = () => {
      const p = state.party[i], b = JSON.parse(JSON.stringify(p.build || {})), m = (b.items || [])[x.k];
      if (!m) return;
      m.corroded = Math.min(5, (+m.corroded || 0) + x.n);
      if (m.corroded >= 5){ m.destroyed = true; m.equipped = false; }
      const ed = b.edition || p.rules || '2024', R = typeof _sktRulesReady !== 'undefined' ? _sktRulesReady[ed] : null;
      if (R && typeof sktComputeCharacter === 'function') state.party[i] = Object.assign({}, p, sktComputeCharacter(b, R, p), { id: p.id, portrait: p.portrait });
      else state.party[i] = Object.assign({}, p, { build: b });
      const line = `<strong>${esc(x.who)}</strong>’s ${esc(x.item)} corrodes (${esc(x.tname)}’s ${esc(x.trait)}): ${m.destroyed ? 'destroyed' : '−' + m.corroded + ' to its damage rolls'}`;
      this._log.unshift(line); this._setResult(line + '.', true);
      save();
      if (typeof syncPartyToCombat === 'function') syncPartyToCombat(i);
      try { panelDefs.party?._render?.(); } catch(e){}
    };
    if (typeof sktUndoable === 'function') sktUndoable(`${x.item} corrodes`, run, { keys: ['skt-combat-v1', 'skt-party-v1'] }); else run();
    this._render();
  },
  _splitAct(id, go){
    this._splits = (this._splits || []).filter(x => x.tid !== id);
    const C = panelDefs.combat, t0 = (state.combatants || []).find(c => c.id === id), sp = t0 && this._splitOf(t0);
    if (!go || !t0 || !sp || !C || typeof C._duplicate !== 'function'){ this._render(); return; }
    const n = Math.floor((+t0.hp || 0) / 2); if (n < 1){ this._render(); return; }
    const to = this._SIZES[Math.max(0, this._SIZES.indexOf(this._sizeWord(t0)) - 1)], L = to[0].toUpperCase() + to.slice(1);
    // One Undo for all of it, the new creature and its token with it (the
    // turn's own snapshot put back the first one's hit points and left the
    // second in the fight), as the map's Copy is.
    const go2 = () => this._splitDo(id, t0, sp, n, to, L);
    if (typeof sktUndoable === 'function') sktUndoable(`${t0.name} · ${sp.name}`, go2, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] }); else go2();
  },
  _splitDo(id, t0, sp, n, to, L){
    const C = panelDefs.combat;
    const was = t0.name, ids = new Set(state.combatants.map(c => c.id));
    // On the map: its token copied beside it, as the map's own copy does.
    const BM = panelDefs.battlemap, tok = BM && (BM._tokens || []).find(k => k && k.cid === id);
    if (tok && typeof BM._copyToken === 'function') BM._copyToken(tok); else C._duplicate(state.combatants.findIndex(c => c.id === id));
    const nc = state.combatants.find(c => !ids.has(c.id)); if (!nc){ this._render(); return; }
    [id, nc.id].forEach(cid => { const k = state.combatants.findIndex(c => c.id === cid); if (k >= 0) state.combatants[k] = Object.assign({}, state.combatants[k], { hp: n, hpMax: n, size: L }); });
    const cells = { tiny: 0.5, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4 }[to];
    if (BM && Array.isArray(BM._tokens)){ BM._tokens.forEach(k => { if (k && (k.cid === id || k.cid === nc.id)) k.size = cells; }); try { BM._saveMap && BM._saveMap(); BM._renderTokens && BM._renderTokens(); } catch(e){} }
    const a = state.combatants.find(c => c.id === id), b = state.combatants.find(c => c.id === nc.id);
    const line = `<strong>${esc(was)}</strong> splits (${esc(sp.name)}): <strong>${esc(a.name)}</strong> and <strong>${esc(b.name)}</strong>, ${esc(L)}, ${n} HP each`;
    this._log.unshift(line); this._setResult(line + '.', true);
    if (typeof C._log === 'function') C._log(was + ' splits into ' + a.name + ' and ' + b.name + ' (' + n + ' HP each)');
    save(); C._render && C._render(); this._render();
  },
  _rampageHint(o, t, before, after){
    if (!o.hit || o.total == null) return;
    const c = this._order().find(x => x.id === o.attackerId);
    if (!c || c.isPC || c.id !== state.activeCombatantId || c.bonusUsed) return;
    const rp = this._rampageOf(c); if (!rp || this._bonusUsesLeft(c, rp.a) === 0) return;
    const go = rp.when === 'bloodied' ? before > 0 && before * 2 <= (+t.hpMax || 0) && after < before
      : !o.ranged && !o.thrown && before > 0 && after <= 0;
    if (!go) return;
    this._setResultAppend(` <span class="tv-dmg-note">${esc(rp.a.name)}: ${esc(c.name)} can move up to half its Speed and make one ${esc(rp.ai >= 0 ? this._attacksFor(c)[rp.ai].name : (rp.want || 'attack'))} — its Bonus row</span>`);
  },
  _bonusRecharging(c, a){ return !!(a && /\(Recharge \d/i.test(a.name) && sktRuleOn('recharge') && (c.rechargeSpent || []).includes(a.name)); },
  _useBonusAction(ai){
    const c = this._active(); if (!c) return;
    const a = this._bonusActionsFor(c)[ai]; if (!a) return;
    if (this._bonusRecharging(c, a)){ this._setResult(`<span class="dim">${esc(c.name)}’s ${esc(a.name)} hasn’t recharged.</span>`, true); this._render(); return; }
    if (this._bonusUsesLeft(c, a) === 0){ this._setResult(`<span class="dim">${esc(c.name)} has no ${esc(a.name)} left today.</span>`, true); this._render(); return; }
    this._snapshot(`${c.name} · ${a.name}`);
    this._spend(c, 'bonusUsed');
    if (this._bonusUsesLeft(c, a) != null) c.usesSpent = Object.assign({}, c.usesSpent, { [a.name]: (+((c.usesSpent || {})[a.name]) || 0) + 1 });
    if (/\(Recharge \d/i.test(a.name)) this._markRechargeSpent(c, a.name);
    // War Cry (a 2024 frost giant): "The giant or one creature of its choice
    // that can see or hear it gains 16 (2d10 + 5) Temporary Hit Points and
    // has Advantage on attack rolls until the start of the giant's next
    // turn" — the one picked on the right if it's on the giant's side, else
    // the giant. It was its text.
    let got = '';
    const wc = /\bor one creature of its choice[^.]*?\bgains \d+ \((\d*d\d+(?:\s*[+−-]\s*\d+)?)\) Temporary Hit Points and has Advantage on attack rolls until the start of the [^.]*?next turn/i.exec(String(a.text || ''));
    if (wc){
      const ally = this._order().find(x => x.id === this._armed && x.id !== c.id && (x.hp || 0) > 0 && this._sideOf(x) === this._sideOf(c));
      const who = ally || c, r = typeof sktRollDice === 'function' ? sktRollDice(wc[1].replace('−', '-')) : { total: 0, detail: '' };
      const rec = who.isPC ? this._partyOf(who) : state.combatants.find(y => y.id === who.id);
      const had = +((rec || {}).tempHp) || 0;
      if (rec && r.total > had) rec.tempHp = r.total;
      const live = state.combatants.find(y => y.id === who.id); if (live) live.warCry = { by: c.id, name: c.name };
      got = ' — <strong>' + esc(who.name) + '</strong>: ' + (r.total > had ? '<strong>' + r.total + '</strong> temporary hit points' : 'keeps its ' + had + ' temporary hit points') + ' <span class="dim">(' + esc(r.detail || wc[1]) + ')</span> and advantage on attack rolls until the start of ' + esc(c.name) + '’s next turn';
      if (who.isPC) panelDefs.party?._render?.();
    }
    // A pounce's follow-up: its Bite at the prone one, queued (after a
    // Multiattack still running), a target to click.
    else if (a.pounceAi != null){
      const L = this._attacksFor(c), it = { ai: a.pounceAi, name: a.name };
      if (this._queue && this._queue.srcId === c.id){ this._queue.items.push(it); got = ' — one ' + esc(L[a.pounceAi].name) + ' after the rest'; }
      else { this._queue = { srcId: c.id, name: c.name, items: [it], i: 0, hits: 0, misses: 0, bonus: true, label: a.name }; got = ' — one ' + esc(L[a.pounceAi].name) + ' at the prone target: pick it'; }
    }
    // Rampage: half its Speed more this turn (as Instinctive Pounce's is
    // counted), and its Bite — a Multiattack still running gets it last, or
    // it is one attack of its own, a target to click. The Action is not
    // spent. Only the Bonus Action was.
    else if ((rp => rp && rp.a.name === a.name)(this._rampageOf(c))){
      const rp = this._rampageOf(c), L = this._attacksFor(c);
      if (typeof sktMoveKey === 'function') c.pounce = sktMoveKey();
      const mi = this._moveNow(c);
      got = ' — up to half its Speed more' + (mi && mi.budget != null ? ' (<strong>' + mi.budget + ' ft</strong> in all' + (mi.moved ? ', ' + mi.moved + ' ft used' : '') + ')' : '');
      if (rp.ai >= 0){
        const it = { ai: rp.ai, name: L[rp.ai].name + ' (' + a.name.replace(/\s*\(.*$/, '') + ')' };
        if (this._queue && this._queue.srcId === c.id){ this._queue.items.push(it); got += ', and one ' + esc(L[rp.ai].name) + ' after the rest'; }
        else { this._queue = { srcId: c.id, name: c.name, items: [it], i: 0, hits: 0, misses: 0, bonus: true, label: a.name.replace(/\s*\(.*$/, '') }; got += ', and one ' + esc(L[rp.ai].name) + ': pick a target'; }
      }
    }
    // Aggressive: up to its Speed more this turn, toward a foe — the map's
    // ruler counts it as it does a Dash, and the Action is still there.
    else if (/\bmoves? up to (?:its|their) speed toward\b/i.test(String(a.text || ''))){
      c.dashes = (c.dashes || 0) + 1;
      const mi = this._moveNow(c);
      got = ' — up to its Speed more this turn, toward a foe it can see' + (mi && mi.budget != null ? ': <strong>' + mi.budget + ' ft</strong> in all' + (mi.moved ? ', ' + mi.moved + ' ft used' : '') : '');
    }
    // (a sewer king's Skitter, a roc's Swoop: its move draws no opportunity attacks)
    else got += esc(this._grantFreeMove(c, a.text));
    this._setResult(`<strong>${esc(c.name)}</strong> — <strong>${esc(a.name)}</strong>${got}.
      <span class="dim">${esc(a.text)}</span>`, true);
    this._log.unshift(`<strong>${esc(c.name)}</strong> bonus action — ${esc(a.name)}`);
    save(); panelDefs.combat?._render?.(); this._render();
  },

  // ─── Recharge ─────────────────────────────────────────────────────────────
  // "Recharge 5–6" means the breath weapon is gone until a d6 says otherwise
  // at the start of the creature's next turn. Nothing tracked it, so the panel
  // would happily let a dragon breathe three rounds running.
  //
  // The roll happens automatically when the turn comes round, and is LOGGED
  // either way — a DM who wants to roll it at the table can see what it came
  // up as, and one who forgets doesn't get a free breath weapon. Keyed on the
  // round so a re-render can't roll it twice.
  _rechargeMin(v){ const m = String(v || '').match(/\d+/); return m ? parseInt(m[0], 10) : 6; },
  // "(3/Day)", "(Recharges after a Short or Long Rest)": counted down, not
  // rolled back. One use a round: a breath applied to each target in turn
  // (Failed, Failed…) is still one breath.
  // A spell from a slot draws on the pool of that level, shared by every
  // spell of the level (a mage's three 3rd-level slots: Fireball or
  // Counterspell), kept in c.slotsUsed.
  _usesLeft(c, a){
    if (a && a.slotLevel) return Math.max(0, (a.slotMax || 0) - (+((c.slotsUsed || {})[a.slotLevel]) || 0));
    return a && a.uses ? Math.max(0, a.uses - (+((c.usesSpent || {})[a.name]) || 0)) : null;
  },
  _ordLevel(n){ return n + ([, 'st', 'nd', 'rd'][n % 10 > 3 || ~~(n % 100 / 10) === 1 ? 0 : n % 10] || 'th'); },
  _usesMax(a){ return a && a.slotLevel ? a.slotMax : a && a.uses; },
  _markUsed(c, a){
    // A monster casting a concentration spell concentrates on it — and stops
    // concentrating on the one before, whose effects end with it.
    if (a && a.conc && a.spellName && c && !c.isPC && c.concentration !== a.spellName){
      if (c.concentration) this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(c.concentration)} ends (concentrating on ${esc(a.spellName)})`);
      c.concentration = a.spellName;
    }
    // An action that moves it without provoking (a gelatinous cube's Engulf,
    // a rime hulk's Trail of Frost): from its stat block's own text.
    if (a && c && !c.isPC && a.name){
      const bare = n => String(n || '').replace(/\s*\(.*$/, '').trim().toLowerCase();
      const raw = this._rawList((this._entryOf(c) || {})._raw, ['actions', 'action']).find(x => bare(x.name) === bare(a.name));
      if (raw) this._grantFreeMove(c, raw.text, true);
    }
    if (!a || !(a.uses || a.slotLevel)) return;
    const at = (state.combatRound || 0) + ':' + (state.activeCombatantId || '');
    if ((c.usesRound || {})[a.name] === at) return;
    c.usesRound = Object.assign({}, c.usesRound, { [a.name]: at });
    if (a.slotLevel) c.slotsUsed = Object.assign({}, c.slotsUsed, { [a.slotLevel]: (+((c.slotsUsed || {})[a.slotLevel]) || 0) + 1 });
    else c.usesSpent = Object.assign({}, c.usesSpent, { [a.name]: (+((c.usesSpent || {})[a.name]) || 0) + 1 });
  },
  _markRechargeSpent(c, name){
    c.rechargeSpent = c.rechargeSpent || [];
    if (!c.rechargeSpent.includes(name)) c.rechargeSpent.push(name);
  },
  _rollRecharges(c){
    if (!c || !sktRuleOn('recharge')) return;
    if (c._rechRound === state.combatRound) return;
    // Stamp the round BEFORE the has-anything-spent check, not after. With the
    // check first, the first render of the turn returned early without
    // stamping, so firing the breath weapon and re-rendering rolled its
    // recharge in the same turn it was spent — the dragon breathed every round.
    c._rechRound = state.combatRound;
    if (!(c.rechargeSpent || []).length) return;
    const list = this._attacksFor(c);
    const still = [];
    c.rechargeSpent.forEach(name => {
      const a = list.find(x => (x.rechargeAs || x.name) === name);
      // (a bonus action's, War Cry's, is in its name: "(Recharge 5–6)")
      const min = this._rechargeMin(a ? a.recharge : (/\(Recharge (\d)/i.exec(name) || [])[1]);
      const roll = this._d(6);
      if (roll >= min){
        this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(name)} recharged <span style="opacity:.7">· d6 ${roll}</span>`);
      } else {
        still.push(name);
        this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(name)} did not recharge <span style="opacity:.7">· d6 ${roll}</span>`);
      }
    });
    c.rechargeSpent = still;
  },

  // ─── Death saves ──────────────────────────────────────────────────────────
  // A downed PC's turn has exactly one legal action, and the panel was
  // offering attacks. The pips and the stabilise/die rules belong to the
  // tracker; this is the roll and the three shortcuts around it.
  _isDowned(c){ return !!(c && c.isPC && (c.hp || 0) <= 0 && !c.dead && !c.stable); },
  _renderDeathSaves(c){
    const ds = c.deathSaves || { success:0, fail:0 };
    const row = (kind, n) => Array.from({ length:3 }, (_, i) =>
      `<span class="tv-ds-pip ${kind} ${(ds[kind] || 0) > i ? 'on' : ''}"></span>`).join('');
    return `<div class="tv-actions"><div class="tv-death">
      <span class="tv-multi-tag">Death saves</span>
      <span class="tv-ds"><span class="tv-ds-l">✓</span>${row('success')}</span>
      <span class="tv-ds"><span class="tv-ds-l">✗</span>${row('fail')}</span>
      <input class="tv-in tv-ds-die" data-tvds="die" type="number" min="1" max="20" placeholder="d20?"
             title="The d20 they rolled at the table — blank: roll it here" aria-label="Death save die rolled at the table">
      <button class="btn primary" data-tv="dsroll">${ICO('i-dice')}Roll</button>
      <button class="btn" data-tv="ds" data-kind="success" title="Record a success without rolling">+ ✓</button>
      <button class="btn" data-tv="ds" data-kind="fail" title="Record a failure without rolling">+ ✗</button>
      <span class="tv-note">A 20 brings them back at 1 HP; a 1 counts twice.</span>
    </div></div>`;
  },
  _rollDeathSave(){
    const c = this._active(); if (!this._isDowned(c)) return;
    this._snapshot(`${c.name} · death save`);
    // A PC with advantage on death saves (Durable, Survivor) rolls twice.
    const pc = this._partyOf(c);
    const by = (((pc || {}).sheet || {}).rollAdv || []).filter(x => (x.on || []).includes('death')).map(x => x.label);
    // The die they rolled at the table, typed in: that is the roll (a 20 and
    // a 1 mean what they always do). Blank: rolled here.
    const box = this._body && this._body.querySelector('[data-tvds="die"]');
    const typed = box && box.value !== '' ? Math.round(+box.value) : null;
    const theirs = typed >= 1 && typed <= 20;
    const d1 = theirs ? typed : sktD20Lucky(c, n => this._d(n)), d2 = !theirs && by.length ? sktD20Lucky(c, n => this._d(n)) : null;
    const nat = d2 == null ? d1 : Math.max(d1, d2);
    const advNote = (d2 == null ? '' : ` (advantage, ${by.join(', ')}: ${d1} / ${d2})`) + (theirs ? ' (rolled at the table)' : '');
    const C = panelDefs.combat;
    if (nat === 20){
      // Back on their feet at 1 HP, saves cleared — the one result that isn't
      // just a pip.
      const i = this._order().indexOf(c);
      c.deathSaves = null;
      this._applying = true;
      try { C._applyHpDelta(i, 1, null); } finally { this._applying = false; }
      this._setResult(`<span class="hit">Natural 20</span> — <strong>${esc(c.name)}</strong> is conscious at 1 HP.${esc(advNote)}`, true);
      this._log.unshift(`<strong>${esc(c.name)}</strong> death save — <strong>natural 20</strong>, up at 1 HP`);
    } else {
      const kind = nat >= 10 ? 'success' : 'fail';
      const n = nat === 1 ? 2 : 1;
      const outcome = C._addDeathSave(c.id, kind, n);
      const word = nat === 1 ? 'natural 1 — two failures' : (kind === 'success' ? 'success' : 'failure');
      this._setResult(`Death save <strong>${nat}</strong> — ${esc(word)}${
        outcome === 'stable' ? '. <span class="hit">Stable.</span>' :
        outcome === 'dead' ? '. <span class="miss">Dead.</span>' : '.'}${esc(advNote)}`, true);
      this._log.unshift(`<strong>${esc(c.name)}</strong> death save <strong>${nat}</strong> — ${esc(word)}${outcome ? ' · ' + outcome : ''}`);
    }
    save(); C._render?.(); this._render();
  },

  // ─── Saving throws ────────────────────────────────────────────────────────
  // No attack roll to make, so no d20 and no to-hit reactions: the decision is
  // whether the target made its save. Halve BEFORE resistance and round down,
  // because 5e rounds down at each step and doing it after would hand a point
  // back.
  // `rider`: the save an attack's hit calls for — part of that attack, so it
  // spends nothing of its own.
  _rollSave(ai, half, rider){
    const c = this._active();
    const t = this._order().find(x => x.id === this._armed);
    if (!t){ this._setResult('<span class="dim">Pick a target on the right first.</span>'); this._render(); return; }
    const a = this._attacksFor(c)[ai]; if (!a || !(rider ? a.rider : a.save)) return;
    if (!rider && this._charmBlocks(c, t)) return;
    this._snapshot(`${c.name} · ${a.name}${rider ? ' (save)' : ''} → ${t.name}`);
    if (!rider){
      if (a.recharge) this._markRechargeSpent(c, a.rechargeAs || a.name);
      this._markUsed(c, a);
      this._spend(c, this._econFor(a));
    }
    let detail = '';
    // Evasion: a Dexterity save for half — nothing when saved, half when not.
    // (Avoidance, a displacer beast's: any save)
    const C = panelDefs.combat;
    const ev = !rider && a.save && a.save.half !== false && C && typeof C._evades === 'function' && C._evades(t, a.save.ability);
    const evName = ev && C._hasAvoidance(t) ? 'Avoidance' : 'Evasion';
    // "…or drop to 0 hit points": a failure is all of them (temporary ones
    // too), a success what the text gives a success, if anything.
    const d0 = !rider && a.save && a.save.drop0;
    if (d0 && !half){
      const tmp = (t.isPC ? (this._partyOf(t) || {}).tempHp : t.tempHp) || 0, all = (t.hp || 0) + tmp;
      this._resolve({ attackerId: c.id, attacker: c.name, target: t, save: true, label: a.name + ' (failed) — drops to 0 hit points',
        total: null, crit: false, hit: true, parts: [{ amt: all, type: '' }], detail: 'all its hit points', dmg: all, type: '', magical: true });
      return;
    }
    const parts = ((rider ? a.rider : a).parts || []).map(pt => {
      const r = this._roll(pt.dice);
      // (a drop-to-0 save's damage is the success's, whole)
      const amt = ev ? (half ? 0 : Math.floor(r.total / 2)) : half && !d0 ? Math.floor(r.total / 2) : r.total;
      detail += (detail ? ' · ' : '') + pt.type + ' ' + r.detail + (ev ? (half ? ' → 0' : ' ÷2') : half && !d0 ? ' ÷2' : '');
      return { amt, type: pt.type };
    });
    // What the failed save inflicts besides damage (Frightful Presence's fear).
    const condNote = half || rider ? '' : this._failedDoes(c, t, a, a.save.dc, a.save.ability);
    this._resolve({
      attackerId: c.id, attacker: c.name, target: this._order().find(x => x.id === t.id) || t, save: true,
      label: a.name + (half ? ' (saved)' : ' (failed)') + (ev ? ' — ' + evName : '') + condNote, venom: !!a.venom && (!!rider || !a.rider),
      total: null, crit: false, hit: true, parts, detail,
      dmg: parts.reduce((s, x) => s + x.amt, 0),
      type: parts.length ? parts[0].type : '',
      magical: a.magical || (panelDefs.attacks && (this._entryOf(c) || {})._raw
               ? panelDefs.attacks._parsed(this._entryOf(c)._raw).magical : false),
      // no damage and no condition: what a failure does, in its own words
      ...(!rider && !parts.length && (!a.cond || SKT_TAG_RE.test(a.cond.cond)) && a.effect ? { failText: half ? '' : a.effect } : {}),
    });
    if (!half && !rider) this._failedMoves(c, t, a);
  },
  // …pushed, pulled, an Exhaustion level (after the damage is said).
  _failedMoves(c, t, a){
    if (a.pushSave || a.exh) this._saveElse(c.id, { spell: a.name, push: a.pushSave && a.pushSave.ft, max: a.pushSave && a.pushSave.max, exh: a.exh, npc: true, snap: true }, { rows: [{ id: t.id, passed: false }] });
  },
  // The condition a failed save puts on, and what goes on burning: in words,
  // for the result's line. The Failed button, a Multiattack's step, an eye ray.
  _failedDoes(c, t, a, dc, ability){
    const C = panelDefs.combat; let condNote = '';
    if (a.cond && C && typeof C._inflictCond === 'function'){
      const got = C._inflictCond(t, a.cond.dot || a.cond.swallow ? Object.assign({ name: c.name + '’s ' + a.name }, a.cond) : a.cond, dc, ability, c);
      condNote = got === 'applied' && a.cond.swallow && t.swallowedBy ? ' — ' + (a.cond.swallow.verb || 'swallowed')
        : got === 'applied' ? ' — ' + (typeof sktCondText === 'function' ? sktCondText(a.cond) : a.cond.cond).toLowerCase()
        : got === 'immune' ? ' — immune to ' + a.cond.cond.toLowerCase() : got === 'had' ? ' — already ' + a.cond.cond.toLowerCase() : '';
      // (rolled at the table: by how much isn't known here)
      if (a.cond.by5 && got !== 'immune') condNote += ' (if it failed by 5 or more, ' + a.cond.by5.cond.toLowerCase() + ' too)';
    }
    // …and what burns or eats at it each turn after (Kansaldi's flames, a frond's sap)
    if (a.ongoing && C && typeof C._ongoing === 'function'){ C._ongoing(t, a.ongoing, c, c.name + '’s ' + a.name); condNote += ' — ' + a.ongoing.label; }
    if (a.score && C) condNote += ' — ' + C._lowerScore(t, a.score.ab, /d/.test(a.score.dice) ? this._roll(a.score.dice).total : +a.score.dice).line;
    return condNote;
  },

  // The same action against several creatures at once — see combat.openAreaSave.
  // Preselects the target you have armed; recharge and the action are spent
  // only once the damage is actually applied.
  // `src`/`then`: a legendary action's save step — the legendary creature's,
  // costing no action, and its queue moved on afterwards.
  _areaSave(ai, src, then){
    const c = src || this._active(); if (!c) return;
    const a = this._attacksFor(c)[ai]; if (!a || !a.save) return;
    const C = panelDefs.combat; if (!C || typeof C.openAreaSave !== 'function') return;
    // The DM's own cover picks for this creature this turn carry over (a wall
    // they set for its attacks stands for its breath). The map's guess does
    // not: an area's cover is judged from where it starts, not from the caster.
    const covers = {};
    this._order().forEach(o => { const v = this._covers[this._coverKey(c, o)]; if (v === 2 || v === 5) covers[o.id] = v; });
    C.openAreaSave({ covers,
      name: c.name + ' · ' + a.name, ab: a.save.ability, dc: a.save.dc,
      parts: (a.parts || []).map(p => ({ dice: p.dice, type: p.type })),
      ...(a.thrown ? { note: 'The damage is for a throw of ' + a.thrown.ft + ' feet: ' + a.thrown.dice + ' for each 10. For a shorter one, change the dice above and press Reroll.' } : {}),
      half: !!a.save.half, exclude: c.id, targets: this._armed && this._armed !== c.id ? [this._armed] : [], spell: !!a.spell,
      cond: a.cond || null, ongoing: a.ongoing || null, src: { id: c.id, name: c.name }, drop0: !!a.save.drop0, onSuccess: !!a.save.onSuccess,
      onApplied: (rolled) => {
        // (Vicious Mockery: each that failed has disadvantage on its next attack)
        if (a.failDis){ ((rolled && rolled.rows) || []).forEach(r => { const x = state.combatants.find(y => y.id === r.id); if (!r.passed && x && (x.hp || 0) > 0) x.mocked = { by: c.id, name: c.name, spell: a.name }; }); save(); }
        if (a.pushSave || a.exh) this._saveElse(c.id, { spell: a.name, push: a.pushSave && a.pushSave.ft, max: a.pushSave && a.pushSave.max, exh: a.exh, npc: true }, rolled);
        if (a.recharge) this._markRechargeSpent(c, a.rechargeAs || a.name);
        this._markUsed(c, a);
        if (!src) this._spend(c, this._econFor(a));
        if (then) then();
        this._render();
      },
    });
  },

  _manualAttack(){
    const b = this._body;
    const t = this._order().find(x => x.id === this._armed);
    if (!t){ this._setResult('<span class="dim">Pick a target on the right first.</span>'); this._render(); return; }
    const raw = parseInt(b.querySelector('[data-tvman="tohit"]').value, 10);
    const dmg = parseInt(b.querySelector('[data-tvman="dmg"]').value, 10);
    if (isNaN(dmg)){
      this._setResult('<span class="dim">Enter the damage.</span>'); this._render(); return;
    }
    // The attack total is OPTIONAL. Somebody rolling their own dice does not
    // come to this row to report a miss — they say "missed" and the turn moves
    // on — so requiring the number meant typing one in purely to get past the
    // check. Blank means it hit: no roll to compare, and _commit already omits
    // the "18 vs AC 16" clause when total is null, which is the same path a
    // saving throw takes. Filling it in still adjudicates against AC, because
    // letting the panel make that call is a legitimate reason to enter it.
    const rolled = !isNaN(raw);
    const type = (b.querySelector('[data-tvman="type"]').value || '').trim();
    // A rolled attack gets `magical` from the monster's own stat block. A
    // typed number carries no such clue, and defaulting it to false is not
    // neutral — it asserts "nonmagical", which is the one thing that makes
    // "immune to bludgeoning, piercing and slashing from nonmagical attacks"
    // bite. A paladin's magic longsword hand-rolled at a werewolf did 0.
    const magEl = b.querySelector('[data-tvman="magical"]');
    const magical = !!(magEl && magEl.checked);
    const c = this._active();
    // Every other path that changes HP takes an undo snapshot — rolled
    // attacks, saves, death saves, the ±  adjuster. This one didn't, which
    // left the only route where the number is TYPED as the only route with no
    // way back. A stray zero here is the likeliest mistake in the panel.
    this._snapshot(`${c ? c.name : 'Someone'} · manual ${dmg}${type ? ' ' + type : ''} → ${t.name}`);
    // Cover counts against a typed total too.
    const cov = c ? this._coverFor(c, t) : { ac: 0 };
    if (cov.total){ this._setResult(`<strong>${esc(t.name)}</strong> has total cover — it can&rsquo;t be targeted directly. <span class="dim">(Change it under the targets.)</span>`, true); this._render(); return; }
    this._resolve({ attackerId: c && c.id, attacker: c ? c.name : 'Someone', label: 'attack', target: t,
                    total: rolled ? raw : null, crit: false, magical, acBonus: cov.ac || 0, hitNote: rolled ? this._coverNote(cov) : '',
                    hit: rolled ? raw >= (sktAcOf(t) || 10) + (cov.ac || 0) : true, dmg, type, detail: '' });
  },

  _adjust(sign){
    const t = this._order().find(x => x.id === this._armed); if (!t) return;
    const el = this._body.querySelector('[data-tvadj="amt"]');
    const n = Math.abs(parseInt(el && el.value, 10) || 0); if (!n) return;
    this._snapshot(`${t.name} ${sign < 0 ? '−' : '+'}${n}`);
    const before = t.hp;
    const C = panelDefs.combat; if (!C) return;
    const i = this._order().indexOf(t);
    this._applying = true;
    try { C._applyHpDelta(i, sign < 0 ? -n : n, null); } finally { this._applying = false; }
    C._render?.();
    const after = (this._order().find(x => x.id === t.id) || t).hp;
    const word = sign < 0 ? 'took' : 'regained';
    this._setResult(`<span class="dim">${esc(t.name)} ${word} <strong>${n}</strong> — ${before} → ${after}</span>`, true);
    this._log.unshift(`<strong>${esc(t.name)}</strong> ${word} <strong>${n}</strong> <span style="opacity:.7">· ${before} → ${after}</span>`);
    this._render();
  },

  // ─── Opportunity attacks ──────────────────────────────────────────────────
  // The one reaction triggered by movement rather than by a roll, which is why
  // the hit prompt could never house it. Its home is the map.
  // Raise the opportunity-attack prompt for a token that just moved.
  //
  // Called from this panel's own drag AND from the Battle Map's — the check
  // used to live inline in the drag handler here, so moving a creature on the
  // big map provoked nothing at all. That is the map a DM actually drags on,
  // which made the whole feature look broken.
  //
  // Safe to call with no combatant, no movement or a prompt already open; it
  // decides. A token with no combatant can be moved but cannot provoke —
  // there is nobody in the order for the reaction to belong to.
  // `from.elev`: its height before, when the move was up or down — flying
  // straight up out of a giant's reach provokes like walking away does.
  _checkProvoke(tok, from){
    if (!this._body || !tok || !from || !sktRuleOn('oa')) return;
    const dz = from.elev != null ? Math.abs((+tok.elev || 0) - (+from.elev || 0)) : 0;
    if (tok.x === from.x && tok.y === from.y && !dz) return;
    if (this._pending) return;
    const mover = this._order().find(c => this._tokenFor(c) === tok)
      || (tok.cid && this._order().find(c => c.id === tok.cid));
    if (!mover) return;
    const rows = this._provokedBy(mover, from);
    if (!rows.length) return;
    const cs = this._cs() || 50;
    const per = this._ftPerCell(), flat = sktGridFeet((tok.x - from.x) / cs, (tok.y - from.y) / cs, this._diagRule(), per);
    const ft = dz ? sktGridFeet(flat / per, dz / per, this._diagRule(), per) : flat;
    this._pending = { kind:'move', mover, rows, moved: ft };
    this._render();
  },

  // The mover's last move taken back: the opportunity attack it drew, unanswered, goes.
  _moveTakenBack(tok){
    const o = this._pending;
    if (!o || o.kind !== 'move' || !o.mover || !tok) return;
    const mt = this._tokenFor(o.mover);
    if (mt && (mt === tok || (mt.id != null && mt.id === tok.id))){ this._pending = null; if (this._body) this._render(); }
  },
  _provokedBy(mover, fromXY){
    const now = this._tokenFor(mover);
    if (!now) return [];
    // Edge to edge, so a giant's reach is counted from its side, not its middle.
    // …and at the height it was (unchanged by a move across: a flyer 30 ft
    // up moving away from the fighter below never had it in reach).
    // (who it is, too: a Gloom Stalker leaving in the dark isn't seen to go)
    const at = { x: fromXY.x, y: fromXY.y, size: now.size, elev: fromXY.elev != null ? fromXY.elev : now.elev, cid: now.cid, isPC: now.isPC, label: now.label };
    const ft = (t, q) => this._edgeFeet(t, q);
    // "A hostile creature that you can see moves out of your reach": the map's
    // light and walls, once for all of them.
    const S = typeof sktSightSrc === 'function' ? sktSightSrc(this._map()) : null;
    // The entire purpose of the Disengage action. The panel has detected
    // opportunity attacks since it could read token positions, and spent
    // and logged the action since the economy bar existed, but never
    // connected the two — so a creature that disengaged was still
    // attacked for walking away.
    // (Sentinel: "even if they take the Disengage action")
    // Tactical Shift: the move after Second Wind, up to half its Speed.
    const ts = mover.tshift, tsMi = ts && typeof sktMoveKey === 'function' && ts.k === sktMoveKey() ? this._moveNow(mover) : null;
    if (tsMi && tsMi.moved <= (+ts.from || 0) + (ts.ft != null ? ts.ft : Math.floor((tsMi.speed || 0) / 2))) return [];
    // Flyby: "The owl doesn't provoke opportunity attacks when it flies out
    // of an enemy's reach" — an owl, a peryton, a dragonnel, a 2024 dragon
    // (63 stat blocks), and a druid wild-shaped into one. It drew them.
    if (this._flyby(mover)) return [];
    // A move of its own that says so: a vampire's legendary Move, a roc's
    // Swoop, a gelatinous cube's Engulf — "without provoking opportunity
    // attacks", that far. Strahd's Move drew the whole party's.
    if (this._freeMoveCovers(mover, now)) return [];
    return this._order().filter(c => {
      if (mover.disengaged && !this._hasSentinel(c)) return false;
      if (c.id === mover.id || (c.hp || 0) <= 0 || c.reactionUsed || (c.conditions || []).includes('No opportunity attacks') || this._incap(c) || this._surprisedNow(c)) return false;
      if (this._sideOf(c) === this._sideOf(mover)) return false;
      const t = this._tokenFor(c); if (!t) return false;
      const reach = this._reachOf(c);
      if (!(ft(t, at) <= reach && ft(t, now) > reach)) return false;   // had them, doesn't now
      // …unless a wall stood between them (total cover): a goblin walking off
      // along the far side of a wall was offered to the fighter through it.
      if (this._wallCoverAt(t, at) === 'total') return false;
      // …or it couldn't see it go: in the dark without darkvision, or blinded
      // (blindsight that reaches it still counts).
      const sn = typeof sktTokenSenses === 'function' ? sktTokenSenses(t) : {};
      const blind = (c.conditions || []).some(k => String(k).toLowerCase() === 'blinded');
      if (blind && !((+sn.blindsight || 0) >= ft(t, at))) return false;
      if (!blind && S && S.on && typeof sktCanSee === 'function' && !sktCanSee(S, t, at, sn)) return false;
      return true;
    });
  },
  // A monster's own move that "doesn't provoke opportunity attacks" (sktFreeMoveOf
  // reads it): kept on it for the turn it was used in — on its own turn, by
  // how far it walks from then; off it (a legendary action, a reaction), by
  // how far it ends from where it stood. Returns the line for the result, or ''.
  // `once`: an action whose steps each pass here (one per target) grants it once.
  _grantFreeMove(c, text, once){
    if (!c || c.isPC || typeof sktFreeMoveOf !== 'function' || typeof sktMoveKey !== 'function' || !sktMoveKey()) return '';
    const fm = sktFreeMoveOf(text); if (!fm) return '';
    const live = (state.combatants || []).find(x => x.id === c.id) || c;
    const src = String(text).slice(0, 60);
    if (once && live.freeMove && live.freeMove.k === sktMoveKey() && live.freeMove.src === src) return '';
    const tok = this._tokenFor(c);
    let ft = fm.ft;
    if (ft == null && fm.mult){
      const B = this._bm(), sp = ((this._entryOf(c) || {})._raw || {}).speed;
      const num = x => parseInt(String(x && typeof x === 'object' ? (x.number ?? '') : (x ?? '')).match(/\d+/) || '', 10);
      let base = tok && B && typeof B._tokenSpeed === 'function' ? B._tokenSpeed(tok) : null;
      if (sp && typeof sp === 'object'){
        const sw = num(sp.swim), fl = num(sp.fly);
        if (fm.kind === 'swim' && sw > 0) base = sw;
        else if (fm.kind === 'fly' && fl > 0) base = fl;
        else if (fm.kind === 'any') base = Math.max(+base || 0, sw || 0, fl || 0);
      }
      ft = base != null ? Math.floor(base * fm.mult) : null;
      if (ft == null) return '';
    }
    const own = c.id === state.activeCombatantId, mi = own ? this._moveNow(c) : null;
    live.freeMove = { k: sktMoveKey(), ft, src, x: tok ? tok.x : null, y: tok ? tok.y : null, elev: tok ? (+tok.elev || 0) : 0, from: mi ? mi.moved : null };
    c.freeMove = live.freeMove;
    return ft != null ? ' — it can move up to ' + ft + ' ft without provoking opportunity attacks' : ' — it moves without provoking opportunity attacks this turn';
  },
  _freeMoveCovers(c, now){
    const live = c && ((state.combatants || []).find(x => x.id === c.id) || c), fm = live && live.freeMove;
    if (!fm || typeof sktMoveKey !== 'function' || fm.k !== sktMoveKey()) return false;
    if (fm.ft == null) return true;
    if (fm.from != null){ const mi = this._moveNow(live); if (mi) return mi.moved <= fm.from + fm.ft; }
    if (fm.x == null || !now) return false;
    const cs = this._cs() || 50, per = this._ftPerCell();
    const flat = sktGridFeet((now.x - fm.x) / cs, (now.y - fm.y) / cs, this._diagRule(), per);
    const dz = Math.abs((+now.elev || 0) - (+fm.elev || 0));
    return (dz ? sktGridFeet(flat / per, dz / per, this._diagRule(), per) : flat) <= fm.ft;
  },
  // Sentinel (the feat): a character who has it.
  _hasSentinel(c){
    const p = c && c.isPC ? this._partyOf(c) : null; if (!p) return false;
    return (((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Sentinel' && !f.info) || (p.feats || []).some(f => /^Sentinel$/i.test(String((f && f.name) || f)));
  },
  // Sentinel's Guardian: a creature within 5 ft of the sentinel attacks
  // someone else — 2024, and hits them; 2014, hit or miss — and the sentinel
  // can answer with an opportunity attack. Offered under the result; it was
  // listed among Creambak's reactions and did nothing.
  _sentinelCheck(o, t){
    const atk = this._order().find(x => x.id === o.attackerId);
    if (!atk || !t || o.save) return;
    const ids = this._order().filter(s => s.id !== atk.id && s.id !== t.id && !s.reactionUsed && (s.hp || 0) > 0 && !this._incap(s)
      && this._hasSentinel(s) && this._sideOf(s) !== this._sideOf(atk) && (o.hit || this._edOf(s) === '2014')
      && (f => f == null || f <= 5)(this._ftBetween(s, atk))).map(s => s.id);
    this._sentinel = ids.length ? { turn: this._turnKey(), atkId: atk.id, ids } : null;
  },
  _renderSentinel(){
    const s = this._sentinel; if (!s || s.turn !== this._turnKey()) return '';
    const atk = this._order().find(x => x.id === s.atkId); if (!atk || (atk.hp || 0) <= 0) return '';
    const who = s.ids.map(id => this._order().find(x => x.id === id)).filter(w => w && !w.reactionUsed && (w.hp || 0) > 0);
    if (!who.length) return '';
    return `<div class="tv-onhit tv-sentinel"><span class="tv-onhit-l"><b>Sentinel</b> — ${esc(atk.name)} attacked someone else:</span>`
      + who.map(w => `<button class="btn" data-tv="sentinel" data-id="${esc(w.id)}" title="${esc(w.name)}’s reaction: an opportunity attack against ${esc(atk.name)} — a hit stops it for the turn">${esc(w.name)} attacks</button>`).join('')
      + `<button class="tv-manual-x" data-tv="sentx" title="No reaction" aria-label="Dismiss">✕</button></div>`;
  },
  _useSentinel(id){
    const s = this._sentinel, who = this._order().find(x => x.id === id), atk = s && this._order().find(x => x.id === s.atkId);
    // (another sentinel beside it can still answer)
    if (s) s.ids = s.ids.filter(x => x !== id);
    if (!who || !atk || who.reactionUsed){ this._render(); return; }
    who.reactionUsed = true;
    const list = this._attacksFor(who);
    const melee = list.find(a => !a.save && !a.ranged && !a.spell && (a.pc ? a.dmgText : (a.parts || []).length));
    this._log.unshift(`<strong>${esc(who.name)}</strong> — Sentinel: an opportunity attack on <strong>${esc(atk.name)}</strong> <span style="opacity:.7">· reaction spent</span>`);
    if (melee){ this._rollAttack(list.indexOf(melee), { attacker: who, target: atk, label: melee.name + ' (Sentinel)', reaction: true, halt: true }); return; }
    save(); this._render();
  },
  _useOA(whoId){
    const o = this._pending; if (!o || o.kind !== 'move') return;
    const who = this._order().find(c => c.id === whoId);
    this._pending = null;
    if (!who){ this._render(); return; }
    who.reactionUsed = true;
    // Someone answered the move with an attack: it happened, and can't be
    // taken back now.
    { const B = this._bm(), mt = this._tokenFor(o.mover), live = mt && B && (B._tokens || []).find(k => k && k.id === mt.id);
      const had = !!((mt && mt.mvBack) || (live && live.mvBack));
      if (mt) delete mt.mvBack;
      if (live) delete live.mvBack;
      if (had && live){ try { B._saveMap(); B._footMove && B._footMove(); } catch(e){} } }
    const list = this._attacksFor(who);
    // A melee attack, as the rule says: the first one that wasn't a save took
    // Zindle's hand crossbow (his sheet's first row) for his.
    const melee = list.find(a => !a.save && !a.ranged && !a.spell && (a.pc ? a.dmgText : (a.parts || []).length));
    if (melee){
      // Attacker and target passed explicitly. An opportunity attack takes
      // nobody's turn, so the turn pointer must not move even for an instant —
      // _applyHpDelta saves, and a borrowed pointer got written to storage.
      this._rollAttack(list.indexOf(melee),
        { attacker: who, target: o.mover, label: melee.name + ' (opportunity attack)', reaction: true, halt: this._hasSentinel(who) });
      return;
    }
    this._setResult(`<strong>${esc(who.name)}</strong> takes an opportunity attack on
      <strong>${esc(o.mover.name)}</strong> <span class="dim">— roll it, then use the manual row
      or the −/+ under the target list.</span>`, true);
    this._log.unshift(`<strong>${esc(who.name)}</strong> opportunity attack on <strong>${esc(o.mover.name)}</strong> <span style="opacity:.7">· reaction spent</span>`);
    save(); this._render();
  },

  // ─── Initiative, add and remove ───────────────────────────────────────────
  // All four delegate to the Combat Tracker rather than reimplementing it. Its
  // _removeCombatantAt already handles passing the turn on and ticking the
  // round when the last creature in the order leaves; a second implementation
  // here would be a second set of those bugs.
  _setInit(id, v){
    const c = this._order().find(x => x.id === id);
    if (!c || isNaN(v)) return;
    c.initiative = v;
    panelDefs.combat?._sortByInitiative?.(true);
    save(); panelDefs.combat?._render?.(); this._render();
  },
  // The Combat Tracker's roll, then sorted — there were two of these, and
  // only this one put the fight in order afterwards.
  _rollNpcInit(){
    const C = panelDefs.combat;
    if (C && typeof C._rollInitiative === 'function') C._rollInitiative();
    C?._sortByInitiative?.(true);
    this._setResult('<span class="dim">Rolled initiative for '
      + this._order().filter(c => !c.isPC).map(c => esc(c.name) + ' ' + c.initiative).join(', ') + '.</span>', true);
    save(); panelDefs.combat?._render?.(); this._render();
  },
  _removeCombatant(id){
    const C = panelDefs.combat; if (!C) return;
    const i = this._order().findIndex(c => c.id === id); if (i < 0) return;
    const gone = this._order()[i];
    if (this._armed === id) this._armed = null;
    if (this._pending && ((this._pending.target && this._pending.target.id === id)
                       || (this._pending.mover && this._pending.mover.id === id))) this._pending = null;
    C._removeCombatantAt(i);
    this._log.unshift(`<strong>${esc(gone.name)}</strong> left the fight`);
    save(); C._render?.(); this._render();
  },
  _endTurn(){
    if (this._pending){ showToast('Resolve the reaction first', { alert: true }); return; }
    this._clearPrompt();
    if (this._queue) this._finishMulti(true);   // the turn ends, so the sequence does
    // Advantage was set for THIS turn (Reckless Attack, a prone target), and
    // an undo that reaches back across a turn boundary would rewind the turn
    // pointer too. Both end here.
    this._adv = 0; this._undo = null;
    this._armed = null;
    this._setResult('');
    panelDefs.combat?._nextTurn?.();
    this._render();
  },

  // ─── Interaction ──────────────────────────────────────────────────────────
  _wire(){
    const b = this._body; if (!b || b._tvWired) return;
    b._tvWired = true;
    // (scroll doesn't bubble: caught on the way down, for whichever strip is there now)
    b.addEventListener('scroll', e => { const s = e.target; if (s && s.classList && s.classList.contains('tv-init')) this._initEdges(s); }, true);

    b.addEventListener('click', e => {
      // An end-of-turn save card: the tracker's own, answered there.
      const csp = e.target.closest('[data-csp]');
      if (csp && csp.closest('.tv-condsaves')){ panelDefs.combat?._answerCondSave?.(csp.closest('[data-k]').dataset.k, csp.dataset.csp, csp.dataset.r); return; }
      // The class row is the Party panel's own markup, which speaks data-act
      // rather than data-tv. Checked before the data-tv lookup because those
      // buttons carry no data-tv at all and would otherwise be inert.
      const cls = e.target.closest('[data-act]');
      if (cls && cls.closest('.tv-classrow')){
        if (this._classAction(cls.dataset.act, +cls.dataset.idx)) return;
      }
      const el = e.target.closest('[data-tv]'); if (!el) return;
      const act = el.dataset.tv;
      if (act === 'jump'){
        // Jumping to a pip makes it that creature's turn, so their reaction
        // comes back with it — same rule as advancing normally.
        state.activeCombatantId = el.dataset.id;
        panelDefs.combat?._refreshTurnEconomy?.(el.dataset.id);
        this._armed = null; save(); panelDefs.combat?._render?.(); this._render();
      }
      // Checked before 'arm': the pip lives INSIDE the target button, and
      // closest('[data-tv]') finds the innermost, so this wins the click and
      // opening the menu does not also re-target the attack.
      else if (act === 'actas-end'){ this.actAs(null); }
      else if (act === 'stdopen'){ this._stdOpen = !this._stdOpen; this._render(); }
      else if (act === 'manualopen'){ this._manualOpen = !this._manualOpen; this._render(); }
      else if (act === 'rx'){
        this._rxMenu = (this._rxMenu === el.dataset.id) ? null : el.dataset.id;
        this._render();
      }
      else if (act === 'rxuse'){ this._spendReactionFor(el.dataset.id, el.dataset.key); }
      else if (act === 'actsopen'){ this._toggleActs(); }
      else if (act === 'actpick'){
        const i = +el.dataset.i, id = el.dataset.id;
        // Clicking a chip shows what it does; the detail panel's Use button
        // spends it. Spending straight off the chip meant a mis-tap cost a
        // Focus Point, and left nowhere to put the description.
        this._actMenu = (this._actMenu && this._actMenu.id === id && this._actMenu.i === i)
          ? null : { id, i };
        this._render();
      }
      else if (act === 'actclose'){ this._actMenu = null; this._render(); }
      else if (act === 'actuse'){ this._actMenu = null; this._useActivation(el.dataset.id, el.dataset.i); }
      else if (act === 'rxback'){
        const w = this._order().find(x => x.id === el.dataset.id);
        if (w){ w.reactionUsed = false; this._log.unshift(`<strong>${esc(w.name)}</strong> — reaction handed back`); }
        this._rxMenu = null; save(); panelDefs.combat?._render?.(); this._render();
      }
      else if (act === 'rxclose'){ this._rxMenu = null; this._render(); }
      else if (act === 'mapzoom'){ this._zoomMap(+el.dataset.d); }
      else if (act === 'initedit'){ this._editInit = true;  this._render(); }
      else if (act === 'initdone'){ this._editInit = false; this._render(); }
      else if (act === 'rollinit'){ this._rollNpcInit(); }
      else if (act === 'addmon'){ panelDefs.combat?._openMonsterPicker?.(); }
      else if (act === 'addpc'){ panelDefs.combat?._addPartyToCombat?.(+el.dataset.pi); }
      else if (act === 'addother'){ panelDefs.combat?._addPrompt?.(); }
      else if (act === 'rm'){
        // (as the Combat Tracker's Remove: one Ctrl+Z puts them back, hit
        // points, conditions, place in the order — it was gone for good)
        const who = (this._order().find(c => c.id === el.dataset.id) || {}).name || 'Combatant';
        sktUndoable('Removed ' + who, () => this._removeCombatant(el.dataset.id), { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
      }
      else if (act === 'arm'){
        this._armed = el.dataset.id;
        // Mid-multiattack, clicking a target IS the swing — the target list is
        // already the thing you were reaching for.
        if (this._queue) this._rollQueueStep(el.dataset.id); else this._render();
      }
      // Shift/Alt on a Roll matches the Party panel's attack rows, which have
      // worked that way since before this panel existed.
      else if (act === 'roll'){
        const mode = e.shiftKey ? 1 : (e.altKey ? -1 : null);
        this._rollAttack(+el.dataset.ai, mode == null ? undefined : { mode });
      }
      else if (act === 'adv'){ this._adv = +el.dataset.v; this._render(); }
      else if (act === 'charge'){ const c = this._active(); if (c && !c.isPC && this._chargeAttacks(c).length){ c.charged = c.charged && c.charged.turn === this._turnKey() ? undefined : { turn: this._turnKey() }; save(); } this._render(); }
      else if (act === 'reckless'){ const c = this._active(); if (c && !c.isPC && this._recklessTrait(c) && !c.reckless){ this._snapshot(c.name + ' · Reckless'); c.reckless = { turn: this._turnKey() }; this._setResult(`<strong>${esc(c.name)}</strong> attacks recklessly — advantage on its melee weapon attacks this turn; attacks against it have advantage until the start of its next turn.`, true); save(); } this._render(); }
      else if (act === 'addextra'){ const c = this._active(); if (c && panelDefs.combat && typeof panelDefs.combat.addExtra === 'function') panelDefs.combat.addExtra(c.id, +el.dataset.i); this._render(); }
      else if (act === 'sun'){ state.combatSunlight = !state.combatSunlight; save(); this._render(); }
      else if (act === 'econ'){
        const cur = this._active();
        if (cur){ cur[el.dataset.k] = !cur[el.dataset.k]; save(); panelDefs.combat?._render?.(); this._render(); }
      }
      else if (act === 'stdact'){ this._takeStandardAction(el.dataset.a); }
      // A character's sheet, from their turn: their spells, everything else
      // the panel doesn't draw. What they cast comes back here.
      else if (act === 'state'){ this._toggleState(el.dataset.id, el.dataset.k); }
      else if (act === 'mheal'){ this._monsterHeal(+el.dataset.ai); }
      else if (act === 'sentinel'){ this._useSentinel(el.dataset.id); }
      else if (act === 'sentx'){ this._sentinel = null; this._render(); }
      else if (act === 'brutal'){ const k = this._turnKey() + '|' + state.activeCombatantId; this._brutal = this._brutal === k ? null : k; this._render(); }
      else if (act === 'sheet'){ if (typeof openCharSheet === 'function') openCharSheet(el.dataset.id, el.dataset.tab ? { tab: el.dataset.tab } : {}); }
      else if (act === 'cover'){
        const c = this._active(), t = this._armed && this._order().find(x => x.id === this._armed);
        if (c && t){ const k = this._coverKey(c, t), v = el.dataset.v;
          if (v === 'auto') delete this._covers[k]; else this._covers[k] = v === 'total' ? 'total' : +v;
          this._render(); }
      }
      else if (act === 'readytake' || act === 'readydrop'){ this._readiedAct(el.dataset.id, act === 'readytake'); }
      else if (act === 'aurapick' || act === 'aurago' || act === 'aurax'){ this._auraAct(act.slice(4), +el.dataset.i, el.dataset.id); }
      else if (act === 'ohroll' || act === 'ohfail' || act === 'ohx' || act === 'ohres'){ this._onHitAct(act.slice(2), +el.dataset.i, el.dataset.r); }
      else if (act === 'split' || act === 'splitx'){ this._splitAct(el.dataset.id, act === 'split'); }
      else if (act === 'corrode' || act === 'corrodex'){ this._corrodeAct(el.dataset.k, act === 'corrode'); }
      else if (act === 'pcx'){ this._usePcExtra(el.dataset.k); }
      else if (act === 'pcxcun'){ this._toggleCunning(el.dataset.k); }
      else if (act === 'pcmiss'){ this._rescueMiss(el.dataset.k); }
      else if (act === 'pcmissx'){ this._lastPcMiss = null; this._render(); }
      else if (act === 'pcxx'){ this._lastPcHit = null; this._render(); }
      else if (act === 'standup'){ this._standUp(this._active()); }
      else if (act === 'dmgapply' || act === 'dmgdrop'){ this._dmgRollAct(el.dataset.p, el.dataset.id, act === 'dmgapply'); }
      else if (act === 'confroll') this._confRoll(el.dataset.id);
      else if (act === 'breakfree') this._breakFree(el.dataset.id, el.dataset.k);
      else if (act === 'notesave') this._noteSaveAct(el.dataset.id, el.dataset.k, el.dataset.o);
      else if (act === 'confset'){ const inp = el.parentNode.querySelector('input'); if (inp && inp.value) this._confRoll(el.dataset.id, inp.value); else if (inp) inp.focus(); }
      else if (act === 'castwho'){ const pid = el.dataset.p; this._castReqAct(pid, el.dataset.id, 'who:' + el.dataset.t); }
      else if (act === 'castarea'){ const pid = el.dataset.p; this._castReqAct(pid, el.dataset.id, 'area'); }
      else if (act === 'castgrow'){ const pid = el.dataset.p; this._castReqAct(pid, el.dataset.id, el.dataset.o); }
      else if (act === 'castpoly'){ const pid = el.dataset.p; this._castReqAct(pid, el.dataset.id, 'poly'); }
      else if (act === 'castrun' || act === 'castdrop'){ this._castReqAct(el.dataset.p, el.dataset.id, act === 'castrun'); }
      else if (act === 'ogend'){ this._putOut(this._active(), el.dataset.k, el.dataset.how); }
      else if (act === 'selfdetach'){ this._selfDetach(this._active()); }
      else if (act === 'engesc'){ this._escapeEngulf(this._active()); }
      else if (act === 'plustog'){
        const c = this._active(), k = el.dataset.pk;
        if (c && k){ c.plusOn = Object.assign({}, c.plusOn, { [k]: !(c.plusOn && c.plusOn[k]) }); if (!c.plusOn[k]) delete c.plusOn[k]; if (!Object.keys(c.plusOn).length) c.plusOn = undefined; save(); this._render(); }
      }
      else if (act === 'alttog'){
        const c = this._active(), a = c && this._attacksFor(c)[+el.dataset.ai];
        if (c && a && a.altWhen){ c.altOn = Object.assign({}, c.altOn, { [a.name]: !(c.altOn && c.altOn[a.name]) }); if (!c.altOn[a.name]) delete c.altOn[a.name]; if (!Object.keys(c.altOn).length) c.altOn = undefined; save(); this._render(); }
      }
      else if (act === 'unswallow' || act === 'regurg'){
        const c = this._active(), C = panelDefs.combat;
        const who = !c ? [] : act === 'unswallow' ? (c.swallowedBy ? [c] : []) : this._swallowedIn(c);
        if (who.length && C && typeof C._unswallow === 'function'){
          this._snapshot(`${c.name} · ${act === 'regurg' ? 'Regurgitate' : 'Out'}`);
          who.forEach(x => { const sb = x.swallowedBy; C._unswallow(x, act === 'regurg' ? (sb.verb ? 'released' : 'regurgitated') : sb.dead ? 'out of the corpse' : 'out');
            this._log.unshift(`<strong>${esc(x.name)}</strong> — out of ${esc(sb.name)}${sb.verb ? '' : ', prone'}`); });
          save(); C._render?.(); panelDefs.party?._render?.(); this._render();
        }
      }
      else if (act === 'unhide'){ const c = this._active(); if (c && c.hidden){ c.hidden = null; this._log.unshift(`<strong>${esc(c.name)}</strong> is no longer hidden`); save(); this._render(); } }
      else if (act === 'bonusact'){ this._useBonusAction(+el.dataset.ai); }
      else if (act === 'bonusstd'){ const c = this._active(); if (c && !c.bonusUsed){ this._forceBonus = true; Promise.resolve().then(() => this._takeStandardAction(el.dataset.a, c)).finally(() => { this._forceBonus = false; }); } }
      else if (act === 'undo'){ if (typeof sktUndo === 'function') sktUndo(); else this._undoLast(); }
      else if (act === 'dsroll'){ this._rollDeathSave(); }
      else if (act === 'ds'){
        const c = this._active();
        if (this._isDowned(c)){
          this._snapshot(`${c.name} · death save`);
          const outcome = panelDefs.combat._addDeathSave(c.id, el.dataset.kind, 1);
          this._log.unshift(`<strong>${esc(c.name)}</strong> death save recorded — ${esc(el.dataset.kind)}${outcome ? ' · ' + outcome : ''}`);
          save(); panelDefs.combat._render?.(); this._render();
        }
      }
      else if (act === 'save'){ this._rollSave(+el.dataset.ai, el.dataset.half === '1'); }
      else if (act === 'rider'){ this._rollSave(+el.dataset.ai, el.dataset.half === '1', true); }
      else if (act === 'area'){ this._areaSave(+el.dataset.ai); }
      else if (act === 'multi'){ this._startMulti(); }
      else if (act === 'rays'){ this._shootRays(+el.dataset.ai); }
      else if (act === 'rech'){
        const c = this._active(), name = el.dataset.name;
        if (c && (c.rechargeSpent || []).includes(name)){
          this._snapshot(`${c.name} · ${name} recharged`);
          c.rechargeSpent = c.rechargeSpent.filter(n => n !== name);
          this._log.unshift(`<strong>${esc(c.name)}</strong> — ${esc(name)} recharged <span style="opacity:.7">· rolled at the table</span>`);
          save(); this._render();
        }
      }
      else if (act === 'legend'){ this._useLegendary(el.dataset.id, +el.dataset.ai); }
      else if (act === 'lair'){ this._useLair(el.dataset.id, +el.dataset.i); }
      else if (act === 'qmiss'){ if (this._queue){ this._queue.misses++; this._advanceQueue(); } }
      else if (act === 'qpick'){
        // This swing as another of the attacks the stat block allows.
        const q = this._queue, it = q && q.items[q.i], ai = +el.dataset.ai;
        const src = q && this._order().find(x => x.id === q.srcId);
        const a = src && (this._attacksFor(src) || [])[ai];
        if (it && a && (it.choice || []).includes(ai)){ q.items[q.i] = Object.assign({}, it, { ai, name: a.name, save: !!((a.save || a.rays) && !a.toHit) }); this._render(); }
      }
      else if (act === 'qstop'){ this._finishMulti(true); }
      else if (act === 'qarea'){
        // A save step of the queue against several at once; the queue moves on
        // once the damage is applied.
        const q = this._queue, it = q && q.items[q.i];
        const src = q && this._order().find(x => x.id === q.srcId);
        if (it && src) this._areaSave(it.ai, src, () => { if (this._queue === q){ if (!q.legendary && q.i === 0) this._spend(src, 'actionUsed'); q.hits++; this._advanceQueue(); } });
      }
      else if (act === 'manual'){ this._manualAttack(); }
      else if (act === 'adj'){ this._adjust(+el.dataset.sign); }
      else if (act === 'endfight'){ const CT = panelDefs.combat; if (CT && typeof CT._askEndCombat === 'function') CT._askEndCombat(); }
      else if (act === 'end'){ this._endTurn(); }
      else if (act === 'oa'){ if (el.dataset.id) this._useOA(el.dataset.id); else { this._pending = null; this._render(); } }
      else if (act === 'react'){
        const k = el.dataset.key;
        if (k === '__none') this._commit(this._pending, null);
        else this._useReaction(el.dataset.who, k);
      }
    });

    // change, not input — re-sorting on every keystroke would rip the field out
    // from under the cursor halfway through typing "12".
    b.addEventListener('change', e => {
      const f = e.target.closest('[data-tvinit]');
      if (f) this._setInit(f.dataset.tvinit, parseInt(f.value, 10));
      const as = e.target.closest('[data-tvactas]');
      if (as && as.value) this.actAs(as.value);
      const cl = e.target.closest('[data-tvcleaver]');
      if (cl) this._setCleaver(cl.dataset.tvcleaver, cl.value);
    });

    // Map: enlarge on approach so it is already the right size by the time the
    // cursor arrives, and stay big while dragging or it would collapse under
    // the pointer mid-drag.
    // pointerenter/pointerleave fire for EVERY descendant, not just the box —
    // so crossing onto a token raised an enter and crossing off it raised a
    // leave while the cursor had never left the map. The panel duly collapsed,
    // which re-ran _placeTokens, which destroyed and rebuilt the node under
    // the cursor, which raised another pair: the map flickered open and shut
    // for as long as you moved over it. Only act when the pointer has actually
    // crossed the box's own boundary.
    // The wheel is what a hand reaches for on a map. passive:false because it
    // has to preventDefault — otherwise the panel scrolls under the pointer at
    // the same time and the zoom is unusable.
    b.addEventListener('wheel', e => {
      const map = e.target.closest && e.target.closest('.tv-map'); if (!map) return;
      e.preventDefault();
      this._zoomMap(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });

    const leftTheMap = (map, to) => !to || !map.contains(to);
    b.addEventListener('pointerenter', e => {
      if (!this._canExpandMap()) return;
      const map = e.target.closest && e.target.closest('.tv-map'); if (!map) return;
      if (!leftTheMap(map, e.relatedTarget)) return;   // moved WITHIN the map
      if (!this._mapBig){ this._mapBig = true; this._reflowMap(); }
    }, true);
    b.addEventListener('pointerleave', e => {
      const map = e.target.closest && e.target.closest('.tv-map'); if (!map) return;
      if (!leftTheMap(map, e.relatedTarget)) return;
      // relatedTarget is null when the pointer leaves the window OR when the
      // element under it was just re-rendered, so fall back to geometry: if
      // the cursor is still inside the (now larger) box, it hasn't left.
      if (e.relatedTarget == null && e.clientX != null){
        const r = map.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right &&
            e.clientY >= r.top  && e.clientY <= r.bottom) return;
      }
      // Not while a gesture is in flight. The token-drag guard was here from
      // the start; the PAN needs it just as much — grabbing the enlarged map
      // and dragging carries the pointer past its edge almost immediately, and
      // collapsing then resized the box under the hand mid-drag. The cell size
      // changes with it, so the map lurched and the pan read as broken.
      if (this._mapBig && !this._drag && !this._pan){ this._mapBig = false; this._reflowMap(); }
    }, true);

    // Pan by dragging the map itself. Without it the frame was whatever the
    // panel decided, and on a phone — where the map no longer enlarges — there
    // was no way at all to look at a square that wasn't already in shot.
    // Anything that is a token or a control keeps its own handler.
    b.addEventListener('pointerdown', e => {
      if (e.target.closest('.tv-tok') || e.target.closest('.tv-map-zoom')) return;
      const map = e.target.closest('.tv-map'); if (!map) return;
      const vp = this._viewport();
      this._pan = { x: e.clientX, y: e.clientY, px: this._panX || 0, py: this._panY || 0, vp };
      try { map.setPointerCapture(e.pointerId); } catch(err){}
    });
    b.addEventListener('pointermove', e => {
      const p = this._pan; if (!p) return;
      const m = b.querySelector('.tv-map'); if (!m) return;
      const src = this._map();
      const deg = src.rotation || 0;
      const quarter = deg === 90 || deg === 270;
      const boxW = m.clientWidth, boxH = m.clientHeight;
      const W = quarter ? boxH : boxW, H = quarter ? boxW : boxH;
      const cell = Math.min(W / p.vp.w, H / p.vp.h) || 1;
      // Screen delta → map delta: the same inverse rotation the token drag
      // uses, or dragging left would pan up on a quarter-turned map.
      const sx = e.clientX - p.x, sy = e.clientY - p.y;
      const d = deg === 90  ? { x:  sy, y: -sx }
              : deg === 180 ? { x: -sx, y: -sy }
              : deg === 270 ? { x: -sy, y:  sx }
              :               { x:  sx, y:  sy };
      // Move the LAYER, don't redraw the map.
      //
      // Re-placing on every frame meant repainting a 3000px background image,
      // re-running the grid and stroke canvas and writing left/top on every
      // token — all on the main thread, all inside the frame budget. Even
      // coalesced to one per frame that is too much work to hit 60fps, and
      // the pan lagged the finger.
      //
      // A transform on the rotation layer is composited: no layout, no paint,
      // no main-thread work per frame. The layer is drawn with a margin of
      // overdraw around the visible box (see _placeTokens), so sliding it
      // reveals real map rather than blank edges. The true coordinates are
      // committed once, on release — or mid-drag if the finger travels past
      // the overdraw and we run out of pre-drawn map.
      const mx = this._overdrawX || 0, my = this._overdrawY || 0;
      if (mx && (Math.abs(d.x) > mx * 0.85 || Math.abs(d.y) > my * 0.85)){
        // Out of pre-drawn map: commit what we have and start a fresh drag
        // from here, so the pan can continue indefinitely.
        this._panX = p.px - d.x / cell;
        this._panY = p.py - d.y / cell;
        this._vp = null;
        this._placeTokens();
        this._pan = { x: e.clientX, y: e.clientY, px: this._panX, py: this._panY, vp: this._viewport() };
        e.preventDefault();
        return;
      }
      const rot = m.querySelector('.tv-map-rot');
      if (rot){
        const deg2 = src.rotation || 0;
        rot.style.transform = (deg2 ? `rotate(${deg2}deg) ` : '')
          + `translate3d(${d.x}px, ${d.y}px, 0)`;
      }
      e.preventDefault();
    });
    const endPan = e => {
      if (!this._pan) return;
      const p = this._pan;
      this._pan = null;
      // Convert the composited offset into real coordinates and draw once.
      if (p && e && e.clientX != null){
        const mEl = b.querySelector('.tv-map');
        if (mEl){
          const src = this._map(), deg = src.rotation || 0;
          const quarter = deg === 90 || deg === 270;
          const W = quarter ? mEl.clientHeight : mEl.clientWidth;
          const H = quarter ? mEl.clientWidth  : mEl.clientHeight;
          const cell = Math.min(W / p.vp.w, H / p.vp.h) || 1;
          const sx = e.clientX - p.x, sy = e.clientY - p.y;
          const d = deg === 90  ? { x:  sy, y: -sx }
                  : deg === 180 ? { x: -sx, y: -sy }
                  : deg === 270 ? { x: -sy, y:  sx }
                  :               { x:  sx, y:  sy };
          this._panX = p.px - d.x / cell;
          this._panY = p.py - d.y / cell;
          this._vp = null;
        }
      }
      this._placeTokens();
      // The collapse was suppressed for the length of the drag, so settle it
      // now: if the hand finished outside the box, let it shrink back.
      const m = b.querySelector('.tv-map');
      if (!m || !this._mapBig || !this._canExpandMap()) return;
      const r = m.getBoundingClientRect();
      const inside = e && e.clientX != null &&
        e.clientX >= r.left && e.clientX <= r.right &&
        e.clientY >= r.top  && e.clientY <= r.bottom;
      if (!inside){ this._mapBig = false; this._reflowMap(); }
    };
    b.addEventListener('pointerup', endPan);
    b.addEventListener('pointercancel', endPan);

    b.addEventListener('pointerdown', e => {
      const t = e.target.closest('.tv-tok'); if (!t) return;
      // Movable whether or not the Battle Map panel happens to be open. It
      // used to refuse — the panel owns the token array, so with it closed
      // there was nothing to write to — but the auto-token reconciler already
      // edits the stored JSON directly for exactly this case, so the route
      // exists. Refusing meant the map sat there, right in front of you, inert,
      // and on a phone the Battle Map is rarely the panel you have open.
      // Tokens with no combatant are draggable too — they are on the map, so
      // they are part of the picture — they just can't provoke anything.
      const c = t.dataset.tvtok ? this._order().find(x => x.id === t.dataset.tvtok) : null;
      const tok = c ? this._tokenFor(c)
                    : this._map().tokens.find(x => x.label === t.dataset.tvlabel);
      if (!tok) return;
      this._drag = { id: c ? c.id : null, tok, from: { x: tok.x, y: tok.y } };
      try { t.setPointerCapture(e.pointerId); } catch(err){}
      e.preventDefault();
    });
    b.addEventListener('pointermove', e => {
      if (!this._drag) return;
      const m = b.querySelector('.tv-map'); if (!m) return;
      const tok = this._drag.tok; if (!tok) return;
      const src = this._map(), vp = this._viewport(), r = m.getBoundingClientRect();
      const cs = src.cs || 50;
      // Undo the map's rotation before doing any cell maths. The pointer is in
      // screen space and the layout inside .tv-map-rot is not, so on a turned
      // map the un-rotated version dropped tokens on the wrong axis entirely.
      // Measured from the box CENTRE because that is the transform origin.
      const deg = src.rotation || 0;
      const quarter = deg === 90 || deg === 270;
      // getBoundingClientRect INCLUDES the 1px border; _placeTokens lays out
      // against clientWidth/clientHeight, which does not. Mixing the two put
      // every drop about a pixel off what the eye had aimed at. Measure the
      // content box, exactly as the drawing does.
      const boxW = m.clientWidth, boxH = m.clientHeight;
      const bx = (r.width - boxW) / 2, by = (r.height - boxH) / 2;
      const W = quarter ? boxH : boxW, H = quarter ? boxW : boxH;
      const sx = e.clientX - r.left - bx - boxW / 2;
      const sy = e.clientY - r.top  - by - boxH / 2;
      const un = deg === 90  ? { x:  sy, y: -sx }
               : deg === 180 ? { x: -sx, y: -sy }
               : deg === 270 ? { x: -sy, y:  sx }
               :               { x:  sx, y:  sy };
      const lx = un.x + W / 2, ly = un.y + H / 2;
      // Same letterbox the tokens are drawn with, or the drop lands a square
      // off wherever the black bars are.
      const cell = Math.min(W / vp.w, H / vp.h);
      const offX = (W - cell * vp.w) / 2, offY = (H - cell * vp.h) / 2;
      // Free placement unless the map itself asks for snapping. Forcing a
      // square snap here was wrong twice over: it overrode the DM's own
      // setting, and this campaign's map is a HEX grid, so the lattice being
      // snapped to is not the one printed on the map.
      if (!src.snap){
        const fx = vp.x + (lx - offX) / cell, fy = vp.y + (ly - offY) / cell;
        tok.x = Math.max(0, Math.min(src.cols, fx)) * cs;
        tok.y = Math.max(0, Math.min(src.rows, fy)) * cs;
        this._placeTokens();
        return;
      }
      const cx = vp.x + Math.floor((lx - offX) / cell);
      const cy = vp.y + Math.floor((ly - offY) / cell);
      // Snap to the CENTRE of the dropped cell, the same convention the battle
      // map's own drop uses. Writing the corner put the token half a square up
      // and to the left of the square it was dropped on, on the real map —
      // this is the panel writing through to shared state, so the error was
      // not cosmetic.
      tok.x = (Math.max(0, Math.min(src.cols - 1, cx)) + 0.5) * cs;
      tok.y = (Math.max(0, Math.min(src.rows - 1, cy)) + 0.5) * cs;
      this._placeTokens();
    });
    b.addEventListener('pointerup', () => {
      const d = this._drag; if (!d) return;
      // Hold the camera still. _viewport() freezes while _drag is set, so the
      // map looks right DURING the drag and then jumped the instant you let
      // go — the automatic frame is the bounding box of the creatures near
      // the actor, and you had just moved one of them. Moving a token should
      // move the token. Convert the frozen frame into the pan offset that
      // reproduces it, so the fit button and the next turn still reset it.
      this._holdFrame();
      this._drag = null;
      const B = this._bm();
      const mover = d.id ? this._order().find(x => x.id === d.id) : null;
      const tok = d.tok;
      // Write through to the battle map — this IS its token, so the panel and
      // the map can't disagree about where anyone is standing.
      //
      // By id, into the map's CURRENT array. `tok` is the object we grabbed at
      // pointerdown, and an update from another device mid-drag replaces the
      // map's whole token array — so the move was written onto an orphaned
      // copy and the save that followed sent the creature's OLD position.
      // Measured: a player's move landing while the DM dragged the ogre here
      // lost the DM's move outright.
      // The feet walked, on the turn's count — the battle map's own measure
      // when it is set up (it knows a hex grid), else the squares here.
      // A grappler brings what it holds along.
      if (d.from && (tok.x !== d.from.x || tok.y !== d.from.y) && typeof sktMoveBackMark === 'function') sktMoveBackMark(this._map().tokens, tok, d.from.x, d.from.y);
      const held = d.from && typeof sktDragHeld === 'function' ? sktDragHeld(this._map().tokens, tok, tok.x - d.from.x, tok.y - d.from.y) : [];
      if (d.from && typeof sktNoteMove === 'function' && (tok.x !== d.from.x || tok.y !== d.from.y)){
        const cs = this._cs() || 50, prev = typeof sktTurnDiag === 'function' ? sktTurnDiag(tok) : 0;
        const ft = B && B._body && typeof B._feetBetweenPts === 'function' ? B._feetBetweenPts(d.from.x, d.from.y, tok.x, tok.y, prev)
          : sktGridFeet((tok.x - d.from.x) / cs, (tok.y - d.from.y) / cs, this._diagRule(), this._ftPerCell(), prev);
        const dg = B && B._body && typeof B._diagBetweenPts === 'function' ? B._diagBetweenPts(d.from.x, d.from.y, tok.x, tok.y)
          : (this._map().gridType === 'hex' ? 0 : sktGridDiag((tok.x - d.from.x) / cs, (tok.y - d.from.y) / cs));
        // Difficult terrain is the battle map's: what it adds on the way.
        const rough = B && B._body && typeof B._terrainExtra === 'function' ? B._terrainExtra(tok, d.from.x, d.from.y, tok.x, tok.y) : 0;
        sktNoteMove(this._map().tokens, tok, ft, dg, rough, B && B._body && typeof B._thornsWith === 'function' ? B._thornsWith(tok, B._walkPts(d.from.x, d.from.y, tok.x, tok.y), held) : null);
      }
      if (B && B._body){
        const live = (B._tokens || []).find(x => x && x.id === tok.id);
        if (live && live !== tok){ live.x = tok.x; live.y = tok.y; live.mv = tok.mv; if (tok.mvBack) live.mvBack = tok.mvBack; else delete live.mvBack; }
        held.forEach(h => { const lh = (B._tokens || []).find(x => x && x.id === h.id); if (lh && lh !== h){ lh.x = h.x; lh.y = h.y; } });
        B._renderTokens?.(); B._saveMap?.();
      }
      else {
        // Panel closed: edit the stored JSON, the same way the auto-token
        // reconciler does. setItem is enough to sync — realtime.js patches
        // Storage.prototype and pushes any dirtied key.
        try {
          const raw = localStorage.getItem('skt-battlemap-v1');
          const dd = raw ? JSON.parse(raw) : null;
          if (dd && Array.isArray(dd.tokens)){
            const t2 = dd.tokens.find(x => x && x.id === tok.id);
            held.forEach(h => { const h2 = dd.tokens.find(x => x && x.id === h.id); if (h2){ h2.x = h.x; h2.y = h.y; } });
            if (t2){ t2.x = tok.x; t2.y = tok.y; if (tok.mv) t2.mv = tok.mv;
                     localStorage.setItem('skt-battlemap-v1', JSON.stringify(dd)); }
          }
        } catch(err){ console.warn('[SKT] token move', err); }
      }
      this._checkProvoke(tok, d.from);
      this._render();
    });
  },

  // The enlarge is a class swap, but token offsets are computed from the box's
  // pixel size — so they have to be recomputed once it has the new one.
  // Pin the frame exactly where it is now, expressed as a pan offset so
  // everything that clears a pan clears this too.
  _holdFrame(){
    const frozen = this._vp; if (!frozen) return;
    this._panX = 0; this._panY = 0; this._vp = null;
    const auto = this._viewport();                 // where it would land unaided
    // frozen ALREADY contains the pan that produced it, so the new offset is
    // the whole difference — not the old pan plus it. Adding px here counted
    // it twice, and since this runs on every map change the error compounded:
    // five token moves walked the camera from 9,4 to 0,0.
    this._panX = frozen.x - auto.x;
    this._panY = frozen.y - auto.y;
    this._vp = null;
  },

  // dir: -1 out, +1 in, 0 back to the automatic frame. Steps through a fixed
  // ladder rather than multiplying, so the readout is always a round number
  // and repeated clicks can't drift to 137%.
  _zoomMap(dir){
    const L = this._MAP_ZOOMS;
    if (!dir){ this._mapZoom = 1; this._panX = 0; this._panY = 0; }
    else {
      let i = L.indexOf(this._mapZoom);
      if (i < 0){ i = L.indexOf(1); }
      this._mapZoom = L[Math.max(0, Math.min(L.length - 1, i + dir))];
    }
    this._vp = null;              // the frame is derived, so drop the cache
    this._placeTokens();
    const rd = this._body && this._body.querySelector('.tv-map-zoom [data-d="0"]');
    if (rd){
      rd.textContent = this._mapZoom === 1 ? 'fit' : Math.round(this._mapZoom * 100) + '%';
      rd.classList.toggle('off', this._mapZoom === 1);
    }
  },

  // The map box mid-way through its 160ms grow or shrink.
  _mapMoving(m){
    return !!(m && typeof m.getAnimations === 'function' && m.getAnimations().some(a => a.transitionProperty === 'width' || a.transitionProperty === 'height'));
  },
  _reflowMap(){
    const b = this._body; if (!b) return;
    const m = b.querySelector('.tv-map'); if (!m) return;
    m.classList.toggle('big', this._mapBig);
    const h = m.querySelector('.tv-map-hint');
    if (h) h.textContent = this._mapBig ? 'drag a token — reach updates live, and leaving it provokes'
                                        : (matchMedia('(pointer: coarse)').matches ? 'tap to enlarge' : 'hover to enlarge');
    // .tv-map ANIMATES its width and height over 160ms. One rAF lands in the
    // middle of that, so _placeTokens measured a box part-way through growing
    // and laid the art, the strokes and every token out at that stale size —
    // the enlarged map ended up with its contents stuck in a small patch of a
    // wide empty box. Place once immediately so the change is instant, then
    // again when the transition actually finishes.
    requestAnimationFrame(() => this._placeTokens());
    // Width and height each end their own transition, at different times:
    // listening for just the first one re-placed while the height was still
    // on its way, and that stale size stuck. (Belt and braces now: with the
    // mid-transition size no longer cached, the selftest can't make this or
    // the 450ms fallback below fail on its own — measured, round 287.)
    const settle = e => {
      if (e.target !== m || (e.propertyName !== 'width' && e.propertyName !== 'height')) return;
      if (this._mapMoving(m)) return;
      m.removeEventListener('transitionend', settle);
      this._placeTokens();
    };
    m.addEventListener('transitionend', settle);
    // A belt-and-braces re-place: transitionend never fires if the size did
    // not actually change (already at that width) or if the panel is hidden.
    clearTimeout(this._reflowT);
    this._reflowT = setTimeout(() => this._placeTokens(), 450);
  },
});
