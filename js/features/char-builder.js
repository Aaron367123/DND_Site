// ============================================================
// CHARACTER BUILDER — make a character, or level one up
// ============================================================
// A step-by-step builder in the spirit of D&D Beyond's, for either rules
// edition. Everything it asks is a choice stored on the build; the sheet is
// recomputed from the build on every change (char-rules.js), so the preview
// on the right is always the real character, and "Create" just saves it.
//
// The same overlay serves three jobs:
//   create   — a blank build, from the Party panel, Ctrl+K or a phone
//   edit     — an existing built character, every step open
//   levelup  — an existing build one level higher, opened on the steps
//              that have something new to decide
//
// It works at phone width: one column, steps across the top, the sheet as
// a strip of headline numbers, the big buttons at the bottom.

let CB = null;   // { build, R, step, mode, idx, onDone, rolls }

const CB_STEPS = [
  { id: 'basics',     label: 'Basics' },
  { id: 'class',      label: 'Class' },
  { id: 'species',    label: 'Species' },
  { id: 'background', label: 'Background' },
  { id: 'abilities',  label: 'Abilities' },
  { id: 'skills',     label: 'Skills' },
  { id: 'levels',     label: 'Levels' },
  { id: 'spells',     label: 'Spells' },
  { id: 'equipment',  label: 'Equipment' },
  { id: 'details',    label: 'Details' },
  { id: 'review',     label: 'Review' },
];

function cbEsc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function cbIsPlayer(){ return document.body.classList.contains('player-mode') || document.body.classList.contains('player-app'); }

// ── Opening ──────────────────────────────────────────────────────────────────
// opts: { idx } to edit or level up the party member at idx; { levelup:true };
// { edition } to start a new build in a given edition; onDone(record, idx).
async function openCharBuilder(opts){
  opts = opts || {};
  const prior = (opts.idx != null) ? state.party[opts.idx] : null;
  // An imported character (a PDF) opened here is rebuilt: its choices are
  // filled in from what the sheet says, so it can be levelled and edited
  // like one made here. Its edition is the one its features are printed in.
  const convert = !!(prior && !prior.build && !prior.foe);
  let build;
  if (prior && prior.build) build = JSON.parse(JSON.stringify(prior.build));
  else build = sktBlankBuild(convert ? cbImportEdition(prior) : (opts.edition || '2024'));
  const mode = prior ? (opts.levelup ? 'levelup' : 'edit') : 'create';
  if (mode === 'levelup') build.level = Math.min(20, (build.level || 1) + 1);
  const multi0 = JSON.parse(JSON.stringify(build.multi || []));
  CB = { build, R: null, step: opts.step || (mode === 'create' ? 'basics' : (mode === 'levelup' ? 'levels' : 'review')),
         mode, idx: opts.idx != null ? opts.idx : null, onDone: opts.onDone || null,
         fromLevel: prior && prior.build ? prior.build.level : null, loading: true, multi0, lvlTo: 'first' };
  if (convert) CB.convertFrom = prior.id;
  // From the app's "Build one" buttons: a start screen first (D&D Beyond's
  // Standard / Quickbuilder choice), rather than straight into Basics.
  if (mode === 'create' && opts.welcome) CB.welcome = true;
  if (mode === 'create' && build.edition === '2024' && !build.sources) build.sources = Object.assign({}, SKT_ALL_SOURCES);
  cbMount();
  await cbLoad(build.edition);
  if (CB && CB.convertFrom && CB.R && !CB.error){
    try { cbFromImported(prior); } catch(e){ CB.error = 'Couldn\u2019t read ' + prior.name + '\u2019s sheet into the builder (' + e.message + ').'; }
    cbRender();
  }
}

// ── Rebuilding an imported character ────────────────────────────────────────
// A PDF gives the results (scores, bonuses, a list of spells and feats); the
// builder keeps the choices that make them. So: everything the sheet names is
// set (class, subclass, species, background, the skills it's proficient in,
// feats, fighting style, masteries, spells, gear), the builder's quick build
// fills whatever is left the way it would for a new character, and the base
// scores are worked backwards so every ability comes out as on the sheet.
// The review lists anything that still differs from the PDF.
const SKT_SPECIES_REPRINT = { 'half-elf': 'Khoravar', 'half elf': 'Khoravar' };
function cbItemName(n){ const s = String(n || '').trim().toLowerCase(); return s.includes(',') ? s.split(',').map(x => x.trim()).reverse().join(' ') : s; }
function cbImportEdition(pc){
  const f = String((pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '');
  if (/PHB-2024|XPHB|\b2024\b/.test(f)) return '2024';
  if (/PHB-2014|\bPHB\s*\d/.test(f)) return '2014';
  return (state.settings && state.settings.builderEdition) || '2024';
}
// Some of a list of spells, taken a level at a time from the highest, so that
// the first few aren't all 1st level.
function cbSpreadSpells(R, list, n){
  const by = {}; list.forEach(x => { const l = (sktRulesSpell(R, x) || {}).level || 0; (by[l] = by[l] || []).push(x); });
  const lvls = Object.keys(by).map(Number).sort((a, b) => b - a), got = new Set();
  for (let i = 0; got.size < n && i < list.length; i++) lvls.forEach(l => { if (got.size < n && by[l][i]) got.add(by[l][i]); });
  return list.filter(x => got.has(x));
}
function cbImportLineage(R, sp, pc, level){
  const blocks = sp && R.edition === '2024' && Array.isArray(sp.additionalSpells) ? sp.additionalSpells.filter(x => x && x.name) : [];
  if (blocks.length < 2) return '';
  const race = String(pc.race || '').toLowerCase(), named = blocks.find(x => race.includes(String(x.name).toLowerCase()));
  if (named) return named.name;
  const have = new Set(((pc.sheet || {}).spells || []).map(n => (sktRulesSpell(R, n) || {}).name).filter(Boolean));
  const hits = blocks.map(x => ({ n: x.name, k: _sktGrantItems(x).filter(it => it.fixed && (it.minLevel || 0) <= level && have.has((sktRulesSpell(R, it.fixed) || {}).name)).length })).sort((a, b) => b.k - a.k);
  return hits[0].k > hits[1].k ? hits[0].n : '';
}
function cbFromImported(pc){
  const R = CB.R, b = CB.build, sh = pc.sheet || {}, notes = [];
  const lc = s => String(s || '').trim().toLowerCase();
  if (R.edition === '2024') b.sources = Object.assign({}, SKT_ALL_SOURCES); else b.allBooks = true;
  const camel = k => String(k).replace(/_([a-z])/g, (m, c) => c.toUpperCase());
  b.name = pc.name || ''; b.icon = pc.icon || '';
  // Class and level: the first class of a multiclass leads.
  const parts = (sh.classLevels && sh.classLevels.length ? sh.classLevels : [{ cls: pc.cls, level: pc.level }])
    .map(p => ({ cls: R.classes.find(c => c.key === lc(p.cls) || lc(p.cls).startsWith(c.key)), level: parseInt(p.level, 10) || 1 })).filter(p => p.cls);
  if (!parts.length) throw new Error('no class the rules know (' + (pc.cls || '?') + ')');
  b.cls = parts[0].cls.name;
  b.level = parts.length > 1 ? parts[0].level : Math.max(1, Math.min(20, parseInt(pc.level, 10) || parts[0].level));
  b.multi = parts.slice(1).map(p => ({ cls: p.cls.name, level: p.level, skills: [], cantrips: [], spells: [], spellbook: [] }));
  const cls = parts[0].cls;
  if (pc.subclass){
    const n = lc(pc.subclass);
    const s = sktRulesSubclass(cls, pc.subclass) || cls.subclasses.find(x => lc(x.name).includes(n) || n.includes(lc(x.shortName)));
    if (s){ b.subclass = s.shortName; } else notes.push('Subclass “' + pc.subclass + '” isn’t in the rules here — pick one');
  }
  // Species and background, by name (a book beyond the handbook switches the others on).
  const exact = (list, name) => { const n = lc(name); return n ? (list.find(x => lc(x.name) === n) || list.find(x => lc(x.name).replace(/[^a-z]/g, '') === n.replace(/[^a-z]/g, ''))) : null; };
  const near = (list, name) => { const n = lc(name); return n ? list.filter(x => n.includes(lc(x.name))).sort((x, y) => y.name.length - x.name.length)[0] || null : null; };
  let sp = exact(R.species, pc.race);
  // A species the newer books reprinted under another name: the 2014 Half-Elf
  // is Eberron's Khoravar in the 2024 era (the data's own reprint note).
  if (!sp && R.edition === '2024' && SKT_SPECIES_REPRINT[lc(pc.race)]){
    sp = exact(R.species, SKT_SPECIES_REPRINT[lc(pc.race)]);
    if (sp) notes.push('“' + pc.race + '” is the ' + sp.name + ' in the 2024 books — switch the rules to 2014 on the Basics step to keep the old one');
  }
  if (!sp && (sp = near(R.species, pc.race))) notes.push('“' + pc.race + '” isn’t in the ' + R.edition + ' rules — ' + sp.name + ' is the closest; check the species step');
  if (sp){ b.species = sp.name; if (sktIsLegacy(b, sp)) notes.push('The ' + sp.name + ' is Legacy content (the 2014 version, since reprinted' + (R.edition === '2024' && SKT_SPECIES_REPRINT[lc(sp.name)] ? ' as the ' + SKT_SPECIES_REPRINT[lc(sp.name)] : '') + '); kept, as on the sheet'); }
  else if (pc.race) notes.push('Species “' + pc.race + '” isn’t in the rules here — pick one');
  // "Custom Background" (D&D Beyond's own): the builder's custom background,
  // with the skills, abilities and origin feat filled in below.
  const customBg = /custom/i.test(pc.background || '');
  const bg = customBg ? null : exact(R.backgrounds, pc.background);
  if (customBg){ b.background = SKT_CUSTOM_BG; b.customBg = { name: 'Custom background', skills: [], tools: [], languages: 0 }; }
  else if (bg){ b.background = bg.name; }
  else if (pc.background) notes.push('Background “' + pc.background + '” isn’t in the rules here — pick one');
  b.details = Object.assign({}, b.details, { alignment: pc.alignment || '', backstory: (sh.bio || {}).backstory || '',
    personality: (sh.bio || {}).traits || '', ideals: (sh.bio || {}).ideals || '', bonds: (sh.bio || {}).bonds || '', flaws: (sh.bio || {}).flaws || '' });
  // Skills it's proficient in: what the background and species don't give
  // are the class's picks (then a species pick), expertise where it has it.
  const prof = sh.skillProf || (typeof csImpProfs === 'function' ? csImpProfs(pc).skillProf : {});
  const want = Object.keys(prof).filter(k => prof[k] >= 1).map(camel), exp = Object.keys(prof).filter(k => prof[k] >= 2).map(camel);
  // A feat's skill picks left unmade count as made by default when the rules
  // work the character out: mark them empty so they aren't taken as given.
  sktBuildFeatNames(b, R).forEach(n => { const f = sktRulesFeat(R, n); if (f && sktFeatChoices(R, b, n, null).choices.some(c => c.kind === 'skills' || c.kind === 'skillsTools')) b.featChoices[n] = Object.assign({ skills: [], tools: [] }, b.featChoices[n]); });
  const granted = new Set(Object.keys(sktComputeCharacter(b, R).sheet.skillProf || {}));
  const skp = sp ? cbSpeciesSkillChoice(sp, sktSpeciesSub(sp, b)) : null;
  const sFrom = new Set(skp ? skp.from : []);
  let left = want.filter(k => !granted.has(k));
  // Expertise first (it needs the proficiency), then what nothing later can cover.
  const rank = (k, later) => (exp.includes(k) ? 0 : 2) + (later(k) ? 1 : 0);
  const take = (from, n, later) => { const got = left.filter(from).sort((x, y) => rank(x, later) - rank(y, later)).slice(0, n); left = left.filter(k => !got.includes(k)); return got; };
  b.skills = take(k => cls.skillChoice.from.includes(k), cls.skillChoice.count, k => customBg || sFrom.has(k));
  if (skp) b.speciesSkills = take(k => sFrom.has(k), skp.count, () => customBg);
  if (customBg) b.customBg.skills = take(() => true, 2, () => false);
  b.expertise = exp;
  // Feats: a fighting style, an origin feat, then the rest into the ASI levels in order.
  if (customBg && R.edition === '2024'){
    // A 2024 Human's Versatile takes the sheet's origin feat first; a custom
    // background gets one only if the sheet has a second (D&D Beyond's custom
    // background has none of its own).
    const origins = (pc.feats || []).map(x => sktRulesFeat(R, String((x && x.name) || x))).filter(f => f && String(f.category || '').split(':')[0] === 'O');
    const speciesTakes = !!(sktRulesSpecies(R, b.species) || {}).feats || b.species === 'Human';
    const o = origins[speciesTakes ? 1 : 0];
    if (o) b.customBg.feat = o.name;
    b.customBg.abilities = SKT_ABS.slice().sort((x, y) => (+((pc.abilities || {})[y]) || 0) - (+((pc.abilities || {})[x]) || 0)).slice(0, 3);
  }
  const bgNow = sktBuildBackground(R, b);
  const owned = new Set([].concat(...((bgNow && bgNow.feats) || []).map(o => Object.keys(o))).map(k => String(k).split(/[|;]/)[0].trim().toLowerCase()));
  const feats = (pc.feats || []).map(x => String((x && x.name) || x)).filter(n => !/^\d+:/.test(n)).map(n => sktRulesFeat(R, n)).filter(Boolean)
    .filter((f, i, a) => a.indexOf(f) === i && f.name !== 'Ability Score Improvement' && !owned.has(lc(f.name)));
  const cat = f => String(f.category || '').split(':')[0];
  const fs = feats.filter(f => cat(f) === 'FS');
  if (fs.length){
    const o = sktOptionalChoices(b, R).find(x => x.kind === 'feat' && (x.types || []).some(t => t.split(':')[0] === 'FS'));
    if (o) b.optional[o.name] = fs.map(f => f.name).slice(0, o.count);
  }
  const origin = feats.filter(f => cat(f) === 'O');
  // The species' feat slot (2024 Human's Versatile, 2014 Variant Human), if it has one.
  const spNow = sktRulesSpecies(R, b.species), subNow = spNow && sktSpeciesSub(spNow, b);
  const speciesSlot = !!spNow && ((R.edition === '2014' && ((subNow && /variant/i.test(subNow.name)) || cbSpeciesGivesFeat(spNow, subNow))) || (R.edition === '2024' && spNow.name === 'Human'));
  if (origin.length && speciesSlot) b.originFeat = origin[0].name;
  const general = feats.filter(f => !fs.includes(f) && !(speciesSlot && origin[0] === f));
  const slots = sktAsiSlots(b, R);
  // General feats into the ASI levels; origin and campaign feats that fit no slot are kept as other feats.
  const intoSlots = general.filter(f => R.edition === '2014' || cat(f) === 'G' || cat(f) === 'EB').slice(0, slots.length);
  slots.forEach((slot, i) => { if (intoSlots[i]) b.asi[slot.key] = { type: 'feat', feat: intoSlots[i].name }; });
  const spare = general.filter(f => !intoSlots.includes(f));
  if (spare.length){ b.extraFeats = spare.map(f => f.name); notes.push(spare.map(f => f.name).join(', ') + ' fit' + (spare.length === 1 ? 's' : '') + ' no feat slot here — kept under Other feats (Feats & levels step)'); }
  // A feat that grants skills (the 2024 Noble's Skilled) takes the ones still
  // unexplained; what it has to spare goes on tools, which move no numbers.
  { const rec0 = sktComputeCharacter(b, R);
    sktBuildFeatNames(b, R).forEach(n => { const f = sktRulesFeat(R, n); if (!f) return;
      sktFeatChoices(R, b, n, rec0).choices.forEach(c => {
        if (c.kind !== 'skills' && c.kind !== 'skillsTools') return;
        const sk = c.kind === 'skillsTools' ? c.options.filter(o => o.startsWith('s:')).map(o => o.slice(2)) : c.options;
        const got = left.filter(k => sk.includes(k)).slice(0, c.count);
        left = left.filter(k => !got.includes(k));
        const ch = Object.assign({}, b.featChoices[n], { skills: got });
        // Tools the PDF lists that nothing else gives; never the first in the
        // list (a Noble's Skilled came back with Alchemist's, Brewer's and
        // Calligrapher's Supplies the PDF never had). Short, it stays to choose.
        if (c.kind === 'skillsTools' && got.length < c.count){
          const pdfT = String((typeof csPdfProfs === 'function' && csPdfProfs(sh.languages).tools) || '').toLowerCase().replace(/[^a-z,]/g, '');
          const own = ((rec0.sheet.proficiencies || {}).tools || []).map(t => String(t).toLowerCase().replace(/[^a-z]/g, ''));
          ch.tools = c.options.filter(o => o.startsWith('t:')).map(o => o.slice(2)).filter(t => { const n = t.toLowerCase().replace(/[^a-z]/g, ''); return pdfT.split(',').includes(n) && !own.includes(n); }).slice(0, c.count - got.length);
        }
        b.featChoices[n] = ch;
      }); }); }
  // A class feature that grants a skill (the 2024 barbarian's Primal Knowledge).
  sktProfChoices(b, R).forEach(c => {
    if (c.kind !== 'skills') return;
    const got = left.filter(k => c.options.includes(k)).slice(0, c.count); if (!got.length) return;
    left = left.filter(k => !got.includes(k));
    b.profPicks = Object.assign({}, b.profPicks); b.profPicks[c.feature] = Object.assign({}, b.profPicks[c.feature], { skills: got });
  });
  // Weapon masteries, as the sheet lists them.
  if (typeof sktImportedMasteries === 'function'){
    const ms = Object.keys(sktImportedMasteries(pc)).filter(n => R.items[n] && R.items[n].mastery);
    const mc = cbMasteryCount(); if (mc && ms.length) b.masteries = ms.slice(0, mc);
  }
  // A 2024 lineage (a tiefling's legacy, an elf's): the one the race names, or
  // the one whose spells are on the sheet. The quick build took the first:
  // Jerry, with Hellish Rebuke and Darkness, came back Abyssal, without them.
  { const lin = cbImportLineage(R, sp, pc, b.level + (b.multi || []).reduce((n, m) => n + (m.level || 0), 0)); if (lin) b.speciesChoice = Object.assign({}, b.speciesChoice, { lineage: lin }); }
  // Spells: the class's own; cantrips apart.
  const always = new Set(sktBuildAlwaysPrepared(b, R).map(lc));
  [...new Set(sh.spells || [])].forEach(n => {
    const s = sktRulesSpell(R, n); if (!s || always.has(lc(s.name))) return;
    if (!sktSpellOnList(s, cls.name, b)) return;
    if (s.level === 0) b.cantrips.push(s.name); else b.spells.push(s.name);
  });
  // Those the species gives (a tiefling's Darkness, a wizard spell too) last:
  // they're the class's as well only where it has room, and never prepared.
  const spSp = new Set((sktSpeciesSpellGrant(R, b) || {}).spells || []), last = l => l.filter(n => !spSp.has(n)).concat(l.filter(n => spSp.has(n)));
  b.cantrips = last(b.cantrips); b.spells = last(b.spells);
  // A wizard's list is the spellbook: every spell on it stays, up to what the
  // book holds. What's prepared is chosen from it further down.
  { const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R)), s0 = sc && ((sc.classes ? sc.classes[0].sc : sc) || {});
    if (s0 && s0.spellbook) b.spellbook = b.spells.slice(0, s0.spellbook); }
  const own = b.spells.filter(n => !spSp.has(n)); b.spells = own;
  // Gear: what it carries, the weapons it attacks with, the armour its AC is made of.
  const items = (pc.inventory || []).map(x => { const m = Object.assign({}, x); delete m.pdf; return m; });
  const has = n => items.some(m => lc(m.name) === lc(n) || lc(m.base) === lc(n));
  (sh.attacks || []).forEach(a => { const k = R.items[lc(a.name)] ? lc(a.name) : cbItemName(a.name); const it = R.items[k]; if (it && /^(M|R)$/.test(String(it.type || '').split('|')[0]) && !has(k)) items.push({ name: typeof _sktTitle === 'function' ? _sktTitle(it.name) : it.name, base: k, qty: 1, weight: +it.weight || 0, equipped: true }); });
  if (typeof csPdfGearItems === 'function' && typeof csGuessPdfGear === 'function'){
    const decl = (pc.acGear && pc.acGear.decl) || csGuessPdfGear(pc, R);
    csPdfGearItems(decl, R).forEach(m => { if (!has(m.base)) { delete m.pdf; items.push(m); } });
  }
  b.items = items; b.equipment = Object.assign({}, b.equipment, { materialized: true });
  // Spells from feats and subclasses (Magic Initiate's two cantrips and a
  // 1st-level spell): the ones on the PDF, from the list the feat's name gives.
  { const mine = [...new Set(sh.spells || [])].map(n => (sktRulesSpell(R, n) || {}).name).filter(Boolean);
    const named = (pc.feats || []).map(x => (/\(([^)]+)\)/.exec(String((x && x.name) || x)) || [])[1]).filter(Boolean).map(lc);
    sktFeatSpells(b, R).forEach(g => {
      if (!g.feat || g.feat === '@species' || g.block || !(g.blocks || []).length) return;
      const bl = g.blocks.find(x => named.includes(lc(x.name)));
      if (bl) b.featChoices[g.feat] = Object.assign({}, b.featChoices[g.feat], { spellList: bl.name });
    });
    sktFeatSpells(b, R).forEach(g => {
      if (!g.feat || g.feat === '@species') return;
      const ch = b.featChoices[g.feat] = Object.assign({}, b.featChoices[g.feat]); ch.spells = (ch.spells || []).slice();
      // (a wizard's Savant spells are in the book besides its own: only what the book had no room for)
      const pool = g.cls === 'wizard' ? mine.filter(n => own.includes(n) && !(b.spellbook || []).includes(n)) : mine;
      g.choices.forEach(c => pool.filter(n => c.options.includes(n) && !ch.spells.includes(n)).slice(0, Math.max(0, c.count - c.picked.length)).forEach(n => ch.spells.push(n)));
      if (!ch.spells.length) delete ch.spells;
      // Not the class's own as well.
      b.cantrips = b.cantrips.filter(n => !(ch.spells || []).includes(n)); b.spells = b.spells.filter(n => !(ch.spells || []).includes(n));
    }); }
  // Languages the PDF lists ("=== LANGUAGES === Common, Elvish"), those the
  // character picks rather than gets.
  { const raw = typeof csPdfProfs === 'function' ? (csPdfProfs(sh.languages).languages || (/===/.test(sh.languages || '') ? '' : sh.languages)) : sh.languages;
    const list = String(raw || '').split(/[,;]+/).map(x => x.trim()).filter(Boolean);
    const known = new Set(String(sktComputeCharacter(b, R).sheet.languages || '').split(', ').map(lc));
    const opts = sktLanguageOptions(R, Object.assign({}, b, { allBooks: true }));
    const n = cbLanguageCount();
    if (n) b.languages = list.map(x => opts.find(o => lc(o) === lc(x))).filter(x => x && !known.has(lc(x))).slice(0, n); }
  // Feature options the features text names: "Primal Order … Warden".
  { const text = String((sh.bio || {}).features || '');
    sktBuildChoices(b, R).forEach(c => {
      const at = text.search(new RegExp(_sktEsc(c.feature), 'i')); if (at < 0) return;
      const win = text.slice(at, at + 2500);
      const hit = (c.spec.options || []).map(o => ({ o, i: win.search(new RegExp('\\b' + _sktEsc(String(o.label || o.value)) + '\\b', 'i')) })).filter(x => x.i >= 0).sort((x, y) => x.i - y.i)[0];
      if (hit){ b.featureChoices = Object.assign({}, b.featureChoices, { [c.feature]: hit.o.value }); }
    }); }
  // A dragonborn's ancestry (or a species' chosen resistance), as the PDF
  // names it: "You have a Bronze Dragon ancestor", "Resistance (Lightning)".
  // It wasn't read, and the quick build below took the first in the list:
  // a Bronze dragonborn came back Black, with acid for lightning.
  let pickedChoice = false;
  if (sp){ const rc = sktSpeciesResistChoice(sp, sktSpeciesSub(sp, b));
    if (rc){
      const text = String((sh.bio || {}).features || '') + ' ' + String(pc.race || '') + ' ' + String(sh.race || '');
      const res = (pc.resistances || []).map(lc);
      const by = rc.kind === 'ancestry'
        ? rc.options.find(o => new RegExp('\\b' + _sktEsc(o.name) + '\\s+(?:dragon|ancestry)\\b|ancestry:?\\s*' + _sktEsc(o.name) + '\\b', 'i').test(text))
          // Else the one ancestry whose damage the PDF resists, when only one fits.
          || ((m => m.length === 1 ? m[0] : null)(rc.options.filter(o => res.includes(lc(o.damage)))))
        : rc.options.find(o => res.includes(lc(o.name)));
      if (by){ b.speciesChoice = Object.assign({}, b.speciesChoice, { [rc.kind === 'ancestry' ? 'ancestry' : 'resist']: by.name }); pickedChoice = true; }
      else pickedChoice = 'ask';
    } }
  // A subclass's pick (a Giant barbarian's Druidcraft or Thaumaturgy, a land
  // druid's land) by the spells the PDF lists, not the first option.
  { const pk = cls && b.subclass ? sktSubclassSpellPick(sktRulesSubclass(cls, b.subclass)) : null;
    if (pk){
      const mine = new Set((sh.spells || []).map(lc));
      const spellsOf = o => JSON.stringify(o.block || {}).match(/[a-z][a-z' /-]+(?=\|[a-z]|#c|")/gi) || [];
      // Named in the features text ("Polar Land •"), else the most of its spells on the sheet.
      const ftext = String((sh.bio || {}).features || '');
      const named = pk.options.find(o => new RegExp('\\b' + _sktEsc(o.value) + '\\b', 'i').test(ftext.replace(new RegExp('[^\\n]*\\b(?:choose|choice|one of)\\b[^\\n]*', 'gi'), '')));
      const hit = named ? { o: named, n: 1 } : pk.options.map(o => ({ o, n: [o.value].concat(spellsOf(o)).filter(x => mine.has(lc(x))).length })).sort((x, y) => y.n - x.n)[0];
      if (hit && hit.n) b.subclassPick = hit.o.value;
    } }
  // Tools the PDF names ("=== TOOLS === Harp, Lute, Wargong"), for each tool
  // the build gets to choose.
  { const norm = x => lc(x).replace(/[^a-z]/g, ''), t = norm(sh.languages || '');
    const listed = String((typeof csPdfProfs === 'function' && csPdfProfs(sh.languages).tools) || '').split(/\s*,\s*/).filter(Boolean);
    const granted = new Set(((sktComputeCharacter(b, R).sheet.proficiencies || {}).tools || []).map(norm));
    const used = new Set();
    sktToolChoices(b, R).forEach(c => { const got = c.options.filter(o => t.includes(norm(o)) && !used.has(norm(o))).slice(0, c.count);
      got.forEach(o => used.add(norm(o)));
      if (got.length){ b.toolPicks = Object.assign({}, b.toolPicks); b.toolPicks[c.key] = got; } });
    // A tool the PDF lists that isn't among the options here (a harp, a war
    // gong, from other books): kept by its own name in a choice with room,
    // so the sheet lists what the PDF lists.
    const extra = listed.filter(x => !used.has(norm(x)) && !granted.has(norm(x)) && !sktToolChoices(b, R).some(c => c.options.some(o => norm(o) === norm(x))));
    sktToolChoices(b, R).forEach(c => { const have = ((b.toolPicks || {})[c.key] || []).slice();
      while (have.length < c.count && extra.length) have.push(extra.shift());
      if (have.length){ b.toolPicks = Object.assign({}, b.toolPicks); b.toolPicks[c.key] = have; } }); }
  // What the PDF says, kept as it says it. The quick build below fills every
  // choice still open with the first option — languages (Abyssal), cantrips
  // and spells to the count, tools (Bagpipes) — which made up things the PDF
  // never had. Those stay open instead, for the player to pick.
  const pdf = { languages: (b.languages || []).slice(), cantrips: (b.cantrips || []).slice(), spells: (b.spells || []).slice(), toolPicks: JSON.parse(JSON.stringify(b.toolPicks || {})), spellbook: (b.spellbook || []).slice(),
                savant: sktFeatSpells(b, R).filter(g => g.cls === 'wizard').map(g => [g.feat, ((b.featChoices[g.feat] || {}).spells || []).slice()]),
                // A feat's skill and tool picks (Skilled), as read above.
                featPicks: Object.fromEntries(Object.entries(b.featChoices || {}).filter(([, v]) => v && (v.skills || v.tools)).map(([k, v]) => [k, { skills: (v.skills || []).slice(), tools: (v.tools || []).slice() }])) };
  // The rest, as for a new character.
  b.abilities.method = 'manual';
  cbQuickBuild();
  b.languages = pdf.languages; b.cantrips = pdf.cantrips; b.spells = pdf.spells; b.toolPicks = pdf.toolPicks; b.spellbook = pdf.spellbook;
  pdf.savant.forEach(([k, v]) => { b.featChoices[k] = Object.assign({}, b.featChoices[k], { spells: v }); });
  Object.entries(pdf.featPicks).forEach(([k, v]) => { b.featChoices[k] = Object.assign({}, b.featChoices[k], v); });
  // Not named in the PDF: left for the player to pick (the sheet lists it
  // among the choices to make), not the first in the list.
  if (pickedChoice === 'ask' && b.speciesChoice){ b.speciesChoice = Object.assign({}, b.speciesChoice); delete b.speciesChoice.ancestry; delete b.speciesChoice.resist;
    notes.push('The PDF doesn’t say which ' + ((sktSpeciesResistChoice(sp, sktSpeciesSub(sp, b)) || {}).kind === 'ancestry' ? 'draconic ancestry' : 'damage resistance') + ' — pick it on the species step'); }
  // Too many spells for the slots it has now (or a spell list the PDF mixed): keep what fits.
  // The PDF doesn't mark which are prepared, so the first it lists are kept: say so.
  { const sc0 = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R)), s00 = sc0 && ((sc0.classes ? sc0.classes[0].sc : sc0) || {}), w0 = s00 && (s00.prepared || s00.known);
    if (w0 && b.spells.length > w0) notes.push('The PDF lists ' + b.spells.length + ' ' + (cls ? cls.name.toLowerCase() : '') + ' spells, more than the ' + w0 + ' this character prepares, and doesn’t mark which: ' + w0 + ' of them, from every level, are ' + (s00.spellbook ? 'prepared, and all are in the spellbook' : 'kept') + ' — check them on the Spells step');
    if (s00 && s00.cantrips != null && b.cantrips.length > s00.cantrips) notes.push('The PDF lists more cantrips than ' + s00.cantrips + ': the first are kept — check them on the Spells step'); }
  const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
  if (sc){ const s0 = (sc.classes ? sc.classes[0].sc : sc) || {};
    if (s0.cantrips != null && b.cantrips.length > s0.cantrips) b.cantrips = b.cantrips.slice(0, s0.cantrips);
    const w = s0.prepared || s0.known; if (s0.spellbook) b.spells = b.spells.filter(n => b.spellbook.includes(n));
    if (w && b.spells.length > w) b.spells = cbSpreadSpells(R, b.spells, w); }
  // Base scores worked backwards: final − every increase the builder adds.
  b.abilities.method = 'manual';
  SKT_ABS.forEach(k => { b.abilities.base[k] = 10; });
  const add = sktBuildAbilities(b, R);
  SKT_ABS.forEach(k => { const f = parseInt((pc.abilities || {})[k], 10); if (!isNaN(f)) b.abilities.base[k] = f - (add[k] - 10); });
  // Hit points: the average if that's what the sheet has, else its number.
  b.hp = { method: 'average', rolls: {} };
  if (sktComputeCharacter(b, R).hpMax !== +pc.hpMax && +pc.hpMax > 0) b.hp = { method: 'manual', manual: +pc.hpMax, rolls: {} };
  CB.convertNotes = notes;
  CB.convertDiff = cbImportDiff(pc, sktComputeCharacter(b, R, pc));
}
// At the top of the review: where this came from, and what to check.
function cbConvertNote(){
  const diff = CB.convertDiff || [], notes = CB.convertNotes || [];
  return '<div class="cb-convert"><b>Rebuilt from ' + cbEsc(CB.build.name) + '\u2019s imported sheet.</b> '
    + 'Every choice the builder needs is filled in from it; saving replaces the imported character with this one (Undo puts it back).'
    + (notes.length ? '<ul class="cb-convert-notes">' + notes.map(n => '<li>' + cbEsc(n) + '</li>').join('') + '</ul>' : '')
    + (diff.length ? '<div class="cb-convert-diff"><b>Not the same as the PDF</b> — change the choices behind these if the PDF is right:<ul>' + diff.map(n => '<li>' + cbEsc(n) + '</li>').join('') + '</ul></div>'
                   : '<div class="cb-convert-ok">✓ Scores, AC, hit points, saves, skills and attacks all match the PDF.</div>')
    + '</div>';
}
// What the rebuilt character works out to that the PDF doesn't say.
function cbImportDiff(pc, rec){
  const out = [], sh = pc.sheet || {}, rs = rec.sheet || {};
  const num = v => parseInt(v, 10);
  // Scores, AC, HP and DCs as numbers; bonuses signed.
  const cmp = (label, a, b) => {
    if (isNaN(num(a)) || isNaN(num(b)) || num(a) === num(b)) return;
    const f = v => /score|^AC$|HP|DC/.test(label) ? String(v) : sktSigned(v);
    out.push(label + ': PDF ' + f(num(a)) + ', builder ' + f(num(b)));
  };
  SKT_ABS.forEach(k => cmp(k.toUpperCase() + ' score', (pc.abilities || {})[k], (rec.abilities || {})[k]));
  cmp('AC', pc.ac, rec.ac);
  cmp('Max HP', pc.hpMax, rec.hpMax);
  SKT_ABS.forEach(k => cmp(k.toUpperCase() + ' save', (sh.saves || {})[k], (rs.saves || {})[k]));
  Object.keys(sh.skills || {}).forEach(k => { const key = String(k).replace(/_([a-z])/g, (m, c) => c.toUpperCase()); cmp((SKT_SKILL_LABEL && SKT_SKILL_LABEL[key]) || k, sh.skills[k], (rs.skills || {})[key]); });
  cmp('Spell save DC', sh.spellSaveDc, rs.spellSaveDc);
  const seen = new Set();
  const elsewhere = new Set([].concat(rs.spells || [], rs.cantrips || [], (rs.featureList || []).map(f => f.name), (rs.activations || []).map(a => a.name)).map(x => String(x).toLowerCase()));
  (sh.attacks || []).forEach(a => {
    const n = String(a.name).toLowerCase(); if (seen.has(n)) return; seen.add(n);
    const m = (rs.attacks || []).find(x => { const xn = String(x.name).toLowerCase(); return xn === n || xn === cbItemName(a.name); });
    if (!m && elsewhere.has(n)) return;
    if (m) cmp(a.name + ' to hit', a.atkBonus, m.atkBonus);
    else out.push(a.name + ': an attack on the PDF the builder doesn\u2019t list (add the weapon on the equipment step, or it\u2019s a feature the builder doesn\u2019t know)');
  });
  return out;
}

// Levelling up a character whose maximum was entered by hand (every imported
// character): the level's hit points were never added, so a monk went to
// level 7 on level 6's 47 and the builder called it done. The new level adds
// its hit die's average and the Constitution modifier, as D&D Beyond does,
// or a roll; the total stays editable.
function cbLevelHd(){
  const b = CB.build, R = CB.R, was = {};
  sktClassLevels(Object.assign({}, b, { level: CB.fromLevel, multi: CB.multi0 || [] }), R).forEach(p => { was[p.key] = p.level; });
  const grew = sktClassLevels(b, R).find(p => p.level > (was[p.key] || 0));
  const cls = sktRulesClass(R, grew ? grew.key : b.cls);
  return (cls && cls.hd) || 8;
}
function cbHpUpGain(how, roll){
  const con = Math.floor(((sktBuildAbilities(CB.build, CB.R) || {}).con - 10) / 2) || 0, hd = cbLevelHd();
  return Math.max(1, (how === 'rolled' ? Math.max(1, Math.min(hd, +roll || 1)) : Math.floor(hd / 2) + 1) + con) + cbHpUpExtra(Math.max(1, Math.floor(hd / 2) + 1 + con));
}
// What else the level brings: Tough's 2, Dwarven Toughness's 1, a feat taken
// now (Tough: 2 for every level) or a Constitution modifier gone up, which
// counts for each level already had. The average between the two levels, less
// the die's. Ulrick, with Tough, was given 9 for level 7, not 11.
function cbHpUpExtra(die){
  const prior = CB.idx != null && typeof state !== 'undefined' ? state.party[CB.idx] : null;
  if (!prior || !prior.build || !CB.R) return 0;
  const avg = x => +sktComputeCharacter(Object.assign({}, x, { hp: { method: 'average', rolls: {} }, overrides: {} }), CB.R).hpMax || 0;
  try { return avg(CB.build) - avg(prior.build) - die; } catch(e){ return 0; }
}
function cbLevelUpHp(){
  const b = CB.build;
  if (CB.mode !== 'levelup' || !CB.fromLevel || CB.hpUp || !b.hp || b.hp.method !== 'manual' || !(+b.hp.manual > 0)) return;
  // From the maximum on the sheet now: it can be changed there directly, and
  // the build's copy then lags (Zindle's said 39 against the sheet's 53, so
  // levelling up took him down to 46).
  const prior = CB.idx != null && typeof state !== 'undefined' ? state.party[CB.idx] : null;
  // (the maximum itself: not lowered by a drain, nor raised by a buff)
  const max = prior ? (typeof prior.hpMaxNormal === 'number' ? prior.hpMaxNormal : +prior.hpMax) - sktBuffSum(prior.id).hp : 0;
  const base = max > 0 ? max : +b.hp.manual;
  CB.hpUp = { base: Math.floor(base), how: 'average', roll: null };
  b.hp = Object.assign({}, b.hp, { manual: CB.hpUp.base + cbHpUpGain('average') });
}
// After a different choice (average or a roll, or the level going to another class).
function cbApplyHpUp(b){
  if (!CB.hpUp || CB.hpUp.typed || !b.hp || b.hp.method !== 'manual') return;
  b.hp = Object.assign({}, b.hp, { manual: CB.hpUp.base + cbHpUpGain(CB.hpUp.how, CB.hpUp.roll) });
}
// The 2024 rules beside the 2014 ones, for the new spells.
async function cbLoad2024(){
  try { await sktRulesLoad('2024'); } catch(e){ return; }
  if (typeof sktCrossEditionSpells === 'function') sktCrossEditionSpells();
  if (CB) cbRender();
}
async function cbLoad(edition){
  CB.loading = true; cbRender();
  try { CB.R = await sktRulesLoad(edition); }
  catch(e){ CB.error = 'The rules data did not load (' + e.message + '). Check the connection and try again.'; }
  if (CB.R && CB.build.edition === '2014' && !CB.build.allBooks && cbUsesOtherBooks(CB.build, CB.R)) CB.build.allBooks = true;
  if (CB.R && CB.build.edition !== '2014') cbEnsureSources(CB.build, CB.R);
  if (CB.R) cbLevelUpHp();
  CB.loading = false;
  cbRender();
  if (CB.R && CB.build.edition === '2014' && CB.build.with2024) cbLoad2024();
}

// Whether anything chosen comes from beyond the handbook — a build made
// before the switch was saved on it.
function cbUsesOtherBooks(b, R){
  const cls = sktRulesClass(R, b.cls), sub = sktRulesSubclass(cls, b.subclass);
  const sp = sktRulesSpecies(R, b.species), bg = sktBuildBackground(R, b);
  const off = x => x && x.core === false;
  return off(sub) || off(sp) || off(sp && sktSpeciesSub(sp, b)) || off(bg)
    || sktBuildFeatNames(b, R).some(n => off(sktRulesFeat(R, n)))
    || [].concat(b.cantrips || [], b.spells || [], b.spellbook || []).some(n => off(sktRulesSpell(R, n)));
}
// A build's sources switched on for everything it already uses: nothing
// chosen disappears when the categories are worked out.
function cbEnsureSources(b, R){
  const S = sktSources(b), cls = sktRulesClass(R, b.cls);
  const used = [sktRulesSubclass(cls, b.subclass), sktRulesSpecies(R, b.species), sktBuildBackground(R, b)]
    .concat(sktBuildFeatNames(b, R).map(n => sktRulesFeat(R, n)), [].concat(b.cantrips || [], b.spells || [], b.spellbook || []).map(n => sktRulesSpell(R, n)))
    .filter(x => x && x.source);
  let changed = !b.sources;
  used.forEach(x => { const c = sktSourceCat(x.source); if (!S[c]){ S[c] = true; changed = true; } if (x.superseded && !S.legacy){ S.legacy = true; changed = true; } });
  if (changed){ b.sources = S; delete b.allBooks; delete b.legacy; }
}
// Whether anything chosen is legacy (2014) content.
function cbUsesLegacy(b, R){
  const cls = sktRulesClass(R, b.cls), leg = x => sktIsLegacy(b, x);
  return leg(sktRulesSubclass(cls, b.subclass)) || leg(sktRulesSpecies(R, b.species)) || leg(sktBuildBackground(R, b))
    || sktBuildFeatNames(b, R).some(n => leg(sktRulesFeat(R, n)))
    || [].concat(b.cantrips || [], b.spells || [], b.spellbook || []).some(n => leg(sktRulesSpell(R, n)));
}
// Cards for one list: the handbook's, then (with other books on) the rest
// under their own heading, each naming its book.
function cbBookCards(list, selected, attr, sub, blurb, img){
  const b = CB.build;
  const core = list.filter(x => x.core !== false);
  const more = list.filter(x => x.core === false && (sktBookOk(b, x) || x.name === selected));
  const card = x => ({ value: x.name, label: x.name, blurb: blurb ? blurb(x) : '', img: img ? img(x) : '', sub: [sub ? sub(x) : '', x.core === false ? (sktIsLegacy(b, x) ? 'Legacy · ' : '') + x.source : ''].filter(Boolean).join(' · ') });
  // (Legacy entries are the older version of something reprinted under a new name.)
  const many = core.length + more.length > 16;
  const inMore = more.some(x => x.name === selected);
  return (many ? '<input class="cb-find" data-cb-find placeholder="Search ' + (core.length + more.length) + '…" aria-label="Search">' : '')
    + cbCards(core.map(card), selected, attr)
    + (more.length ? (more.length > 8
        ? '<details class="cb-more"' + (inMore ? ' open' : '') + '><summary>More from other books <i>' + more.length + '</i></summary>' + cbCards(more.map(card), selected, attr) + '</details>'
        : '<h4 class="cb-books-h">Other books</h4>' + cbCards(more.map(card), selected, attr)) : '');
}
// D&D Beyond's content categories, each a switch (Core Rules always on).
function cbSourcesHtml(){
  const S = sktSources(CB.build);
  return '<div class="cb-sources">' + SKT_SOURCE_CATS.map(([k, l, d]) => '<label class="cb-src' + (S[k] ? ' on' : '') + '"><input type="checkbox" data-cb-srccat="' + k + '"'
    + (S[k] ? ' checked' : '') + (k === 'core' ? ' disabled' : '') + '><span><b>' + cbEsc(l) + '</b><i>' + cbEsc(d) + '</i></span></label>').join('') + '</div>';
}
// A 2014 character taking the 2024 handbook's new spells (D&D Beyond allows it).
function cbWith2024Toggle(){
  if (CB.build.edition !== '2014') return '';
  return '<label class="cb-inline" title="Sorcerous Burst, Starry Wisp, Divine Smite and the rest of the spells first printed in the 2024 Player’s Handbook, alongside the 2014 ones"><input type="checkbox" data-cb-with2024'
    + (CB.build.with2024 ? ' checked' : '') + '> Spells new in the 2024 handbook</label>';
}
function cbBooksToggle(){
  // The 2024 rules use the Sources switches (Basics → Campaign settings) instead.
  if (CB.build.edition !== '2014') return '';
  return '<label class="cb-inline"><input type="checkbox" data-cb-allbooks' + (CB.build.allBooks ? ' checked' : '') + '> Include other books</label>';
}
// Which other books, one by one.
function cbBookListHtml(){
  const b = CB.build; if (!CB.R || !sktExtraSources(b)) return '';
  const S = sktSources(b);
  // The books in the expanded categories that are on (the 2014 core books come whole).
  const books = sktOtherBooks(CB.R).filter(x => b.edition === '2014' || (S[sktSourceCat(x.source)] && /^expanded/.test(sktSourceCat(x.source))));
  if (!books.length) return '';
  const on = src => !Array.isArray(b.books) || b.books.includes(src);
  return '<details class="cb-books"' + (Array.isArray(b.books) ? ' open' : '') + '><summary>Choose the books (' + (Array.isArray(b.books) ? b.books.length : books.length) + ' of ' + books.length + ')</summary>'
    + '<div class="cb-dim"><button class="btn small" data-cb-srcall="1">All</button> <button class="btn small" data-cb-srcall="0">None</button></div>'
    + '<div class="cb-checks cb-booklist">' + books.map(x => '<label class="cb-check' + (on(x.source) ? ' on' : '') + '"><input type="checkbox" data-cb-src="' + cbEsc(x.source) + '"' + (on(x.source) ? ' checked' : '') + '><span>' + cbEsc(x.name) + ' <i>' + x.count + '</i></span></label>').join('') + '</div></details>';
}

function cbMount(){
  document.getElementById('cb-root')?.remove();
  const root = document.createElement('div');
  root.id = 'cb-root'; root.className = 'cb';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Character builder');
  document.body.appendChild(root);
  root.addEventListener('click', cbAnchored(cbOnClick));
  root.addEventListener('change', cbAnchored(cbOnChange));
  root.addEventListener('input', cbAnchored(cbOnInput));
  document.addEventListener('keydown', cbOnKey);
}

// Every change redraws the step, and a redraw put you back where the old
// scroll offset pointed — wrong whenever the change grew or shrank what was
// above (Species' "Include other books" moved the checkbox 660px; a spell's
// "i" jumped to the top every time). So the control you used stays at the
// same spot on screen: found again after the redraw by its data-cb-*
// attributes and the step scrolled by however far it moved. A step change
// still starts at the top.
function cbAnchorSel(el){
  if (!el || !el.attributes) return null;
  const a = [...el.attributes].filter(x => /^data-cb/.test(x.name));
  if (!a.length) return null;
  return el.tagName.toLowerCase() + a.map(x => '[' + x.name + '="' + CSS.escape(x.value) + '"]').join('');
}
function cbAnchored(fn){
  return e => {
    const sc = document.querySelector('#cb-root .cb-main');
    const el = e.target && e.target.closest && e.target.closest('button, input, select, textarea');
    const sel = sc && el && sc.contains(el) ? cbAnchorSel(el) : null;
    const nth = sel ? [...sc.querySelectorAll(sel)].indexOf(el) : -1;
    const top = sel ? el.getBoundingClientRect().top : 0, step = CB && CB.step;
    fn(e);
    if (!sel || !CB || CB.step !== step) return;
    const sc2 = document.querySelector('#cb-root .cb-main'); if (!sc2) return;
    const m = sc2.querySelectorAll(sel), el2 = m[Math.max(0, Math.min(nth, m.length - 1))];
    if (el2 && el2 !== el) sc2.scrollTop += el2.getBoundingClientRect().top - top;
  };
}
function cbClose(){
  document.getElementById('cb-root')?.remove();
  document.removeEventListener('keydown', cbOnKey);
  CB = null;
}
function cbOnKey(e){ if (e.key === 'Escape' && CB && !document.querySelector('.modal-backdrop')) cbAskClose(); }
function cbAskClose(){
  if (!CB) return;
  const dirty = !!(CB.build.cls || CB.build.species || CB.build.name);
  if (!dirty || typeof showConfirm !== 'function'){ cbClose(); return; }
  showConfirm(CB.mode === 'create' ? 'Close the builder? This character has not been created yet.' : 'Close without saving these changes?',
              { title: 'Close builder', confirmLabel: 'Close', danger: true }).then(ok => { if (ok) cbClose(); });
}

// ── Rendering ────────────────────────────────────────────────────────────────
function cbRender(){
  const root = document.getElementById('cb-root'); if (!root || !CB) return;
  if (CB.error){ root.innerHTML = cbShell('<div class="cb-msg">' + cbEsc(CB.error) + '</div>', ''); return; }
  if (CB.loading || !CB.R){ root.innerHTML = cbShell('<div class="cb-msg">Loading the ' + CB.build.edition + ' rules…</div>', ''); return; }
  const rec = sktComputeCharacter(CB.build, CB.R, CB.idx != null ? state.party[CB.idx] : null);
  CB.rec = rec;
  if (CB.welcome){ root.innerHTML = cbWelcomeShell(CB.welcome === 'quick' ? cbQuickFormHtml() : cbWelcomeHtml()); return; }
  const main = (CB_RENDER[CB.step] || CB_RENDER.basics)();
  root.innerHTML = cbShell(main, cbSide(rec));
  const sc = root.querySelector('.cb-main'); if (sc && CB.scrollTop != null){ sc.scrollTop = CB.scrollTop; CB.scrollTop = null; }
  // Coming to a step, the card already chosen is in view: a Human picked
  // earlier sat below the fold of the species list, and going back to
  // check it meant scrolling to find it.
  if (sc && CB.entered){ CB.entered = false; const on = sc.querySelector('.cb-card.on');
    if (on){ const r = on.getBoundingClientRect(), v = sc.getBoundingClientRect(); if (r.bottom > v.bottom) sc.scrollTop += r.top - v.top - Math.max(0, (v.height - r.height) / 2); } }
}

// ── The start screen ─────────────────────────────────────────────────────────
function cbWelcomeShell(main){
  return '<div class="cb-head"><b class="cb-title">New character</b><span class="cb-ed">2024 rules</span>'
    + '<button class="cb-x" data-cb="close" aria-label="Close">✕</button></div>'
    + '<div class="cb-body"><div class="cb-main cb-welcome">' + main + '</div></div>';
}
function cbWelcomeHtml(){
  const card = (act, icon, title, text, primary) => '<button class="cb-start' + (primary ? ' primary' : '') + '" data-cb="' + act + '"><span class="cb-start-ico">' + icon + '</span><b>' + title + '</b><i>' + text + '</i></button>';
  return '<div class="cb-welcome-in"><h2>Make a character</h2><p class="cb-dim">How would you like to start? You can change anything afterwards.</p>'
    + '<div class="cb-starts">'
    + card('start-steps', '🧭', 'Step by step', 'Choose a class, species and background, then scores, skills, spells and gear — with the sheet filling in beside you.', true)
    + card('start-quick', '⚡', 'Quick build', 'Pick a class, a species and a background. Everything else is chosen for you, ready to play.')
    + (typeof panelDefs !== 'undefined' && panelDefs.party && panelDefs.party._importPdf && !cbIsPlayer() ? card('start-pdf', '📄', 'Import from D&D Beyond', 'Read a character sheet exported as a PDF; rebuild it here afterwards if you like.') : '')
    + '</div></div>';
}
// The Quickbuilder: four choices, then the review.
function cbQuickFormHtml(){
  const b = CB.build, R = CB.R;
  const classes = R.classes.filter(c => c.core !== false);
  const species = R.species.filter(s => s.core !== false).map(s => s.name);
  const bgs = R.backgrounds.filter(x => x.core !== false).map(x => x.name);
  const opt = (list, cur) => '<option value="">Choose for me</option>' + list.map(n => '<option' + (n === cur ? ' selected' : '') + '>' + cbEsc(n) + '</option>').join('');
  return '<div class="cb-welcome-in"><button class="btn small" data-cb="start-back">‹ Start</button><h2>Quick build</h2>'
    + '<label class="cb-f">Name<input data-cb-in="name" value="' + cbEsc(b.name) + '" placeholder="Character name" maxlength="60"></label>'
    + '<div class="cb-f">Class' + cbCards(classes.map(cbClassCard), b.cls, 'cb-qcls') + '</div>'
    + '<div class="cb-row"><label class="cb-f cb-grow">Species<select class="cb-sel" data-cb-qsp>' + opt(species, b.species) + '</select></label>'
    + '<label class="cb-f cb-grow">Background<select class="cb-sel" data-cb-qbg>' + opt(bgs, b.background) + '</select></label></div>'
    + '<div class="cb-quick-go"><button class="btn primary" data-cb="start-build"' + (b.cls ? '' : ' disabled') + '>⚡ Build ' + cbEsc(b.name || 'it') + '</button>'
    + '<span class="cb-dim">' + (b.cls ? 'Scores, skills, spells and gear will be chosen to suit a ' + cbEsc(b.cls) + '.' : 'Choose a class first.') + '</span></div></div>';
}
// A class card: its icon, what it's like to play, its die and best ability.
const CB_CLASS_BLURB = {
  barbarian: 'A rage-fuelled warrior who shrugs off blows', bard: 'A performer whose words and music work magic',
  cleric: 'A divine spellcaster: healer, protector or smiter', druid: 'Nature’s spellcaster, able to take animal shapes',
  fighter: 'A weapon and armour expert, simple and sturdy', monk: 'A fast unarmed striker powered by inner focus',
  paladin: 'An armoured holy warrior with healing and smites', ranger: 'A hunter and tracker with a touch of nature magic',
  rogue: 'A sneaky skill expert who strikes where it hurts', sorcerer: 'Born with magic, and able to bend spells to their will',
  warlock: 'A pact-bound caster with eldritch power', wizard: 'A scholar with the biggest book of spells',
  artificer: 'An inventor who builds magic into gear',
};
function cbClassCard(c){
  const prim = [].concat(...(c.primaryAbility || []).map(o => Object.keys(o).filter(k => o[k] === true))).map(k => k.toUpperCase());
  return { value: c.name, label: c.name, icon: (typeof _SKT_CLASS_ICON !== 'undefined' && _SKT_CLASS_ICON[c.key]) || '⚔', blurb: CB_CLASS_BLURB[c.key] || '',
    sub: 'd' + c.hd + (prim.length ? ' · ' + [...new Set(prim)].join(' or ') : '') + ' · saves ' + c.saves.map(s => s.toUpperCase()).join('/') + (c.core === false ? ' · ' + (((CB && CB.R && CB.R.bookNames) || {})[c.source] || c.source) : '') };
}

function cbShell(main, side){
  const todo = cbTodo();
  const count = id => todo.filter(t => t.step === id && !t.soft).length;
  const vis0 = cbVisibleSteps();
  // With no class yet, what's still to choose can't be read past it: the
  // background, abilities and skills showed ✓ before anything was picked.
  const open = id => !CB.build.cls && !['basics', 'class', 'species', 'review', 'details'].includes(id);
  const steps = vis0.map((s, i) => {
    const n = count(s.id), done = !n && s.id !== 'review' && s.id !== 'details' && !open(s.id);
    return '<button class="cb-step' + (CB.step === s.id ? ' on' : '') + (done ? ' done' : '') + '" data-cb-step="' + s.id + '">'
      + '<span class="cb-step-i">' + (n ? '' : done ? '✓' : i + 1) + '</span>' + cbEsc(s.label)
      + (n ? '<span class="cb-step-n" title="' + n + ' still to choose">' + n + '</span>' : '') + '</button>';
  }).join('');
  const need = vis0.filter(s => s.id !== 'review' && s.id !== 'details');
  const pct = need.length ? Math.round(100 * need.filter(s => !count(s.id) && !open(s.id)).length / need.length) : 100;
  const title = CB.mode === 'levelup' ? 'Level up — ' + cbEsc(CB.build.name || 'character') + ' to level ' + CB.build.level
              : CB.mode === 'edit' ? 'Edit ' + cbEsc(CB.build.name || 'character') : 'New character';
  const vis = cbVisibleSteps(), at = vis.findIndex(s => s.id === CB.step);
  const last = at === vis.length - 1;
  const blocking = todo.filter(t => !t.soft);
  return '<div class="cb-head"><b class="cb-title">' + title + '</b>'
    + '<span class="cb-ed">' + (CB.build.edition === '2014' ? '2014 rules' : '2024 rules') + '</span>'
    + '<button class="cb-x" data-cb="close" aria-label="Close">✕</button></div>'
    + '<nav class="cb-steps">' + steps + '</nav>'
    + '<div class="cb-progress" title="' + pct + '% chosen"><i style="width:' + pct + '%"></i></div>'
    + '<div class="cb-body"><div class="cb-main">' + main + '</div>'
    + (side ? '<aside class="cb-side">' + side + '</aside>' : '') + '</div>'
    + '<div class="cb-foot' + (last ? ' last' : '') + '">'
    +   '<button class="btn" data-cb="back"' + (at <= 0 ? ' disabled' : '') + '>‹ Back</button>'
    +   '<span class="cb-foot-todo' + (blocking.length ? '' : ' done') + '">' + (blocking.length ? blocking.length + ' still to choose' : 'Everything chosen') + '</span>'
    +   (last ? (CB.mode === 'create' && typeof openCharSheet === 'function' ? '<button class="btn" data-cb="save">Create</button><button class="btn primary" data-cb="savesheet">Create and open the sheet</button>'
                  : '<button class="btn primary" data-cb="save">' + (CB.mode === 'create' ? 'Create character' : 'Save changes') + '</button>')
             // Levelling up or editing, the choices are usually on one step:
             // save from there, not four Nexts later on Review.
             : (CB.mode !== 'create' ? '<button class="btn" data-cb="save">Save</button>' : '') + '<button class="btn primary" data-cb="next">Next ›</button>')
    + '</div>';
}

// Steps that have nothing to ask are skipped: no Spells for a fighter, no
// Levels page for a level 1 character with no choices there.
function cbVisibleSteps(){
  if (!CB || !CB.R) return CB_STEPS;
  const cls = sktRulesClass(CB.R, CB.build.cls);
  const sc = cls ? sktBuildSpellcasting(CB.build, CB.R, sktBuildAbilities(CB.build, CB.R)) : null;
  const hasLevels = (CB.build.level || 1) > 1 || sktOptionalChoices(CB.build, CB.R).length || cbMasteryCount() > 0
    || (cls && sktBuildChoices(CB.build, CB.R).length);
  return CB_STEPS.filter(s => (s.id !== 'spells' || sc) && (s.id !== 'levels' || hasLevels || !cls));
}

// The live sheet beside every step.
function cbClassLabel(rec){
  const cl = (rec.sheet && rec.sheet.classLevels) || [];
  if (cl.length > 1) return cl.map(p => _sktTitle(p.cls) + ' ' + p.level).join(' / ');
  const cls = sktRulesClass(CB.R, CB.build.cls);
  return cls ? cls.name + ' ' + rec.level : '';
}
function cbSide(rec){
  const b = CB.build, R = CB.R;
  const cls = sktRulesClass(R, b.cls);
  const ab = rec.abilities;
  const abil = SKT_ABS.map(k => '<div class="cb-ab"><span>' + k.toUpperCase() + '</span><b>' + ab[k] + '</b><i>' + sktSigned(sktMod(ab[k])) + '</i></div>').join('');
  const todo = cbTodo(), rules = todo.filter(t => t.rule), left = todo.filter(t => !t.rule);
  return '<div class="cb-sheet">'
    // (a picture as a picture: an uploaded portrait printed its data as text)
    + '<div class="cb-sheet-name">' + (/^data:image|^img\/|^https?:/.test(String(rec.icon || '')) && typeof renderIcon === 'function' ? '<span class="cb-sheet-ico">' + renderIcon(rec.icon, b.name) + '</span>' : cbEsc(rec.icon)) + ' ' + cbEsc(b.name || 'Unnamed') + '</div>'
    + '<div class="cb-sheet-sub">' + cbEsc([rec.race, cbClassLabel(rec), rec.subclass].filter(Boolean).join(' · ') || 'Choose a species and a class') + '</div>'
    + '<div class="cb-big"><div><span>AC</span><b>' + rec.ac + '</b></div><div><span>HP</span><b>' + rec.hpMax + '</b></div>'
    + '<div><span>Init</span><b>' + sktSigned(rec.init) + '</b></div><div><span>Speed</span><b>' + rec.spd + '</b></div>'
    + '<div><span>Prof</span><b>+' + rec.sheet.profBonus + '</b></div></div>'
    + '<div class="cb-abs">' + abil + '</div>'
    + (rec.sheet.acSource ? '<div class="cb-dim">AC from ' + cbEsc(rec.sheet.acSource) + '</div>' : '')
    // The rest of what D&D Beyond's summary shows as you build.
    + '<div class="cb-sidefacts">'
    +   '<div><span>Passive Perception</span><b>' + rec.sheet.passivePerception + '</b></div>'
    +   (rec.sheet.spellSaveDc ? '<div><span>Spell save DC</span><b>' + rec.sheet.spellSaveDc + '</b></div><div><span>Spell attack</span><b>' + cbEsc(rec.sheet.spellAtkBonus) + '</b></div>' : '')
    +   (rec.sheet.size ? '<div><span>Size</span><b>' + cbEsc(rec.sheet.size) + '</b></div>' : '')
    +   (rec.sheet.senses ? '<div><span>Senses</span><b>' + cbEsc(rec.sheet.senses) + '</b></div>' : '')
    +   (rec.sheet.languages ? '<div><span>Languages</span><b>' + cbEsc(rec.sheet.languages) + '</b></div>' : '')
    + '</div>'
    + (rules.length ? '<div class="cb-todo cb-rules"><b>Against the rules</b>' + rules.map(t => '<div class="cb-todo-i rule" data-cb-step="' + t.step + '">' + cbEsc(t.what) + '</div>').join('') + '</div>' : '')
    + (left.length ? '<div class="cb-todo"><b>Still to choose</b>' + left.map(t => '<div class="cb-todo-i' + (t.soft ? ' soft' : '') + '" data-cb-step="' + t.step + '">' + cbEsc(t.what) + '</div>').join('') + '</div>' : (rules.length ? '' : '<div class="cb-done">✓ Ready</div>'))
    + '</div>';
}

// ── Small UI pieces ──────────────────────────────────────────────────────────
// A picture from the art pack: the thumbnail, the full image if there's no
// thumbnail yet, nothing if neither loads.
function cbArtImg(path, alt, full){
  const big = assetUrl(path), small = full ? big : assetThumbUrl(path);
  return '<img src="' + cbEsc(small) + '"' + (small !== big ? ' data-fb="' + cbEsc(big) + '"' : '') + ' alt="' + cbEsc(alt || '') + '" loading="lazy" decoding="async"'
    + ' onerror="if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute(\'data-fb\')}else{this.closest(\'.has-img\')&&this.closest(\'.has-img\').classList.remove(\'has-img\');this.parentNode.remove()}">';
}
function cbCards(items, selected, attr, extra){
  return '<div class="cb-cards">' + items.map(it => {
    const on = selected === it.value;
    return '<button class="cb-card' + (on ? ' on' : '') + (it.icon ? ' has-ico' : '') + (it.img ? ' has-img' : '') + '" data-' + attr + '="' + cbEsc(it.value) + '">'
      + (it.icon ? '<span class="cb-card-ico">' + cbEsc(it.icon) + '</span>' : '')
      + (it.img ? '<span class="cb-card-img">' + cbArtImg(it.img, '') + '</span>' : '')
      + '<b>' + cbEsc(it.label) + '</b>' + (it.blurb ? '<em>' + cbEsc(it.blurb) + '</em>' : '') + (it.sub ? '<span>' + cbEsc(it.sub) + '</span>' : '') + '</button>';
  }).join('') + '</div>' + (extra || '');
}
// A checklist with a limit. `locked` are shown ticked and cannot be changed
// (granted by something else); `max` counts only the free picks.
function cbChecks(options, chosen, max, attr, locked){
  locked = locked || {};
  const free = chosen.filter(v => !locked[v]);
  const full = max != null && free.length >= max;
  return '<div class="cb-checks">' + options.map(o => {
    const v = typeof o === 'string' ? o : o.value, label = typeof o === 'string' ? o : o.label;
    const lock = locked[v];
    const on = !!lock || chosen.includes(v);
    const dis = lock || (!on && full);
    return '<label class="cb-check' + (on ? ' on' : '') + (dis && !on ? ' dim' : '') + '">'
      + '<input type="checkbox" data-' + attr + '="' + cbEsc(v) + '"' + (on ? ' checked' : '') + (dis ? ' disabled' : '') + '>'
      + '<span>' + cbEsc(label) + (lock ? ' <i>' + cbEsc(lock) + '</i>' : '') + '</span></label>';
  }).join('') + '</div>';
}
function cbCounter(have, want, what){
  const ok = have >= want, over = have > want;
  return '<div class="cb-counter' + (over ? ' over' : ok ? ' ok' : '') + '">' + have + ' / ' + want + ' ' + cbEsc(what) + (over ? ' — remove ' + (have - want) : '') + '</div>';
}
function cbFeatureText(text, open){
  const t = String(text || '').trim(); if (!t) return '';
  return '<details class="cb-ft"' + (open ? ' open' : '') + '><summary>What it does</summary><div>' + cbEsc(t).replace(/\n/g, '<br>') + '</div></details>';
}
function cbAbLabel(k){ return SKT_AB_NAME[k] || k; }

// ── Steps ────────────────────────────────────────────────────────────────────
const CB_RENDER = {};

CB_RENDER.basics = () => {
  const b = CB.build;
  const icons = ['⚔', '🗡', '🏹', '🪓', '🛡', '🔥', '✨', '🌿', '🎵', '👊', '📘', '👁', '🐉', '🌙'];
  return '<h3>Basics</h3>'
    + '<div class="cb-quick"><button class="btn primary" data-cb="quick">⚡ Quick build</button><span class="cb-dim">Fills in every choice you haven’t made — scores, skills, spells, gear — with sensible picks for the class. Change anything after.</span></div>'
    + '<div class="cb-row"><label class="cb-f cb-grow">Name<input data-cb-in="name" value="' + cbEsc(b.name) + '" placeholder="Character name" maxlength="60"></label>'
    // 1 to 20 and nothing else: a box let anything be typed, and a level was
    // set on every keystroke ("12" passed through 1).
    + '<label class="cb-f">Level<select class="cb-sel" data-cb-in="level"' + (CB.mode === 'levelup' ? ' disabled' : '') + '>'
    + Array.from({ length: 20 }, (_, i) => '<option value="' + (i + 1) + '"' + ((b.level || 1) === i + 1 ? ' selected' : '') + '>' + (i + 1) + '</option>').join('') + '</select></label></div>'
    + '<div class="cb-f">Portrait<div class="cb-icons">' + (/^data:image|^img\/|^https?:/.test(String(b.icon || '')) ? '<span class="cb-portrait on">' + renderIcon(b.icon, b.name) + '</span>' : '')
    +   '<button class="cb-upload" data-cb="upload" title="Upload a picture">📷 Upload</button>'
    +   icons.map(i => '<button class="' + (b.icon === i ? 'on' : '') + '" data-cb-icon="' + i + '">' + i + '</button>').join('') + '</div></div>'
    + '<details class="cb-settings"' + (CB.settingsOpen ? ' open' : '') + '><summary data-cb="settings"><b>Campaign settings</b><span>' + cbEsc(cbSettingsSummary()) + '</span></summary>'
    + '<div class="cb-f">Rules'
    + (b.edition === '2014'
      ? '<div class="cb-note">Built on the 2014 rules throughout. <button class="btn small" data-cb-ed="2024">Use the 2024 rules</button></div>'
        + '<div class="cb-dim">The 2024 rules can still use 2014 options with Legacy content on' + (CB.convertFrom ? '; the sheet is read again' : ' — the name and level are kept, other choices are cleared') + '.</div>'
      : '<div class="cb-dim">The 2024 rules, as D&D Beyond plays them.</div>')
    + '</div>'
    + (b.edition === '2014' ? '<div class="cb-f">Books' + cbBooksToggle() + cbWith2024Toggle() + cbBookListHtml() : '<div class="cb-f">Sources' + cbSourcesHtml() + cbBookListHtml())
    +   '<div class="cb-dim">' + (b.edition === '2014' ? 'Species, backgrounds, feats, spells and subclasses from the other 2014-era books — Xanathar’s, Tasha’s, Monsters of the Multiverse, the setting books. ' : 'As on D&D Beyond, all are on for a new character; switch off what your table doesn’t use. ') + 'Rules the sheet can’t apply show as text.</div></div>'
    + '<label class="cb-f">Levelling<select class="cb-sel" data-cb-advance><option value="milestone"' + (b.advancement !== 'xp' ? ' selected' : '') + '>Milestone — the DM says when</option>'
    +   '<option value="xp"' + (b.advancement === 'xp' ? ' selected' : '') + '>Experience points</option></select></label>'
    + '</details>';
};
// "2024 rules · every source · milestone": the folded settings in a line.
function cbSettingsSummary(){
  const b = CB.build, S = sktSources(b);
  const on = SKT_SOURCE_CATS.filter(([k]) => S[k]).length;
  return [b.edition === '2014' ? '2014 rules' : '2024 rules',
    b.edition === '2014' ? (b.allBooks ? 'other books on' : 'the handbook') : on === SKT_SOURCE_CATS.length ? 'every source' : on + ' of ' + SKT_SOURCE_CATS.length + ' sources',
    b.advancement === 'xp' ? 'experience points' : 'milestone'].join(' · ');
}

CB_RENDER.class = () => {
  const b = CB.build, R = CB.R;
  const cls = sktRulesClass(R, b.cls);
  const cards = R.classes.map(cbClassCard);
  let html = '<h3>Class</h3>' + cbCards(cards, cls && cls.name, 'cb-cls');
  if (cls){
    const lvl1 = cls.features.filter(f => f.level === 1 && !/Proficiencies/.test(f.name)).map(f => f.name).join(', ');
    html += '<div class="cb-note"><b>' + cbEsc(cls.name) + '</b> — at level 1: ' + cbEsc(lvl1) + '.</div>' + cbClassTableHtml(cls);
    const title = sktRulesInline(cls.subclassTitle);
    if (sktClassLevels(b, R)[0].level >= cls.subclassLevel){
      const subs = cls.subclasses.filter(s => s.core || sktBookOk(b, Object.assign({ core: false }, s)) || s.shortName === b.subclass)
        .filter((s, i, a) => { const same = a.filter(x => x.shortName === s.shortName); const pick = sktRulesSubclass(cls, s.shortName); return same.includes(pick) ? s === pick : same[0] === s; })
        .map(s => ({ value: s.shortName, label: s.shortName, sub: s.core ? '' : s.source }));
      html += '<h4>' + cbEsc(title) + '</h4>' + cbCards(subs, b.subclass, 'cb-sub')
        + cbBooksToggle();
      const sub = sktRulesSubclass(cls, b.subclass);
      const pk = sktSubclassSpellPick(sub);
      if (pk) html += '<h4>' + cbEsc(pk.label) + '</h4>' + cbCards(pk.options.map(o => ({ value: o.value, label: o.value })), b.subclassPick, 'cb-subpick');
      if (sub) html += sktSubclassFeaturesAt(sub, b, b.level).map(f => '<div class="cb-feat"><b>' + cbEsc(f.name) + '</b> <span class="cb-dim">level ' + f.level + '</span>' + cbFeatureText(sktRulesText(f.entries)) + '</div>').join('');
    } else {
      html += '<div class="cb-dim">' + cbEsc(title) + ' is chosen at level ' + cls.subclassLevel + '.</div>';
    }
    if (R.edition === '2014' && cls.features.some(f => f.optional)){
      const on = !!b.optionalFeatures;
      html += '<h4>Optional class features</h4><label class="cb-inline"><input type="checkbox" data-cb-optfeat' + (on ? ' checked' : '') + '> Use Tasha’s optional class features</label>';
      if (on) html += cls.features.filter(f => f.optional && f.level <= (b.level || 1)).map(f => '<div class="cb-feat"><b>' + cbEsc(f.name) + '</b> <span class="cb-dim">level ' + f.level + (f.replaces ? ' · replaces ' + cbEsc(f.replaces) : '') + '</span>' + cbFeatureText(sktRulesText(f.entries)) + '</div>').join('');
    }
    html += cbMulticlassHtml();
  }
  return html;
};
// The class table, as the book prints it: proficiency bonus, features and
// the class's own columns (rages, sneak attack, spell slots…) by level.
function cbClassTableHtml(cls){
  const b = CB.build, L = sktClassLevels(b, CB.R)[0].level;
  const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
  const heads = [];
  (cls.tableGroups || []).forEach(g => (g.colLabels || []).forEach((l, i) => heads.push({ g, i, label: sktRulesInline(String(l)) || ORD[i] })));
  const cell = (h, lv) => { const rows = h.g.rows || h.g.rowsSpellProgression || []; const c = _sktCell((rows[lv - 1] || [])[h.i]); return c == null || c === 0 ? '—' : c; };
  let t = '<table class="cb-ctable"><thead><tr><th>Level</th><th>Prof.</th><th>Features</th>' + heads.map(h => '<th>' + cbEsc(String(h.label)) + '</th>').join('') + '</tr></thead><tbody>';
  for (let lv = 1; lv <= 20; lv++){
    const fs = cls.features.filter(f => f.level === lv && (!f.optional || b.optionalFeatures)).map(f => f.name);
    t += '<tr' + (lv === L ? ' class="on"' : '') + '><td>' + lv + '</td><td>+' + sktProfBonus(lv) + '</td><td>' + cbEsc(fs.join(', ') || '—') + '</td>'
      + heads.map(h => '<td>' + cbEsc(String(cell(h, lv))) + '</td>').join('') + '</tr>';
  }
  return '<details class="cb-ctwrap"><summary>The ' + cbEsc(cls.name) + ' table</summary><div class="cb-ctscroll">' + t + '</tbody></table></div></details>';
}
// More classes: each with its levels (taken from the first class), its
// subclass when it reaches one, and the skill some classes give. The
// character's total level stays what Basics says. There was no
// multiclassing before.
function cbMulticlassHtml(){
  const b = CB.build, R = CB.R;
  const parts = sktClassLevels(b, R);
  const ab = sktBuildAbilities(b, R);
  const first = parts[0];
  let h = '<h4>Multiclass</h4>';
  if (parts.length === 1 && (b.level || 1) < 2) return h + '<div class="cb-dim">From 2nd level a character can take levels in another class.</div>';
  h += '<div class="cb-mc"><div class="cb-mc-row"><b>' + cbEsc(_sktTitle(first.cls)) + '</b><span class="cb-dim">' + first.level + ' level' + (first.level === 1 ? '' : 's') + ' — the rest of the character’s ' + (b.level || 1) + '</span></div>';
  parts.slice(1).forEach((p, i) => {
    const c2 = sktRulesClass(R, p.cls);
    const ok = sktMulticlassOk(R, p.cls, ab) && sktMulticlassOk(R, b.cls, ab);
    h += '<div class="cb-mc-row"><b>' + cbEsc(c2.name) + '</b>'
      + '<span class="cb-counter-ctl"><button class="btn small" data-cb-mclvl="' + i + ':-1"' + (p.level <= 1 ? ' disabled' : '') + ' aria-label="One level less">−</button>'
      + '<span>' + p.level + '</span><button class="btn small" data-cb-mclvl="' + i + ':1"' + (first.level <= 1 ? ' disabled' : '') + ' aria-label="One level more">+</button></span>'
      + '<button class="btn small" data-cb-mcdel="' + i + '">Remove</button></div>';
    if (!ok) h += '<div class="cb-warn">Multiclassing needs ' + cbEsc([sktMulticlassNeedText(R, b.cls), sktMulticlassNeedText(R, p.cls)].filter(Boolean).join('; ')) + ' — raise the score or remove this class.</div>';
    if (p.level >= c2.subclassLevel){
      const subs = c2.subclasses.filter(s => s.core || sktBookOk(b, Object.assign({ core: false }, s)) || s.shortName === p.subclass)
        .filter((s, k, a) => { const same = a.filter(x => x.shortName === s.shortName); const pick = sktRulesSubclass(c2, s.shortName); return same.includes(pick) ? s === pick : same[0] === s; })
        .map(s => ({ value: i + '||' + s.shortName, label: s.shortName, sub: s.core ? '' : s.source }));
      h += cbCards(subs, p.subclass ? i + '||' + p.subclass : '', 'cb-mcsub');
      // Its land, affinity or kind of genie.
      const pk = sktSubclassSpellPick(sktRulesSubclass(c2, p.subclass)), cur = (p.entry || {}).subclassPick;
      if (pk) h += '<div class="cb-dim">' + cbEsc(pk.label) + '</div>' + cbCards(pk.options.map(o => ({ value: i + '||' + o.value, label: o.value })), cur ? i + '||' + cur : '', 'cb-mcpick');
    }
    const sk = _sktSkillChoice(((c2.multiclassing || {}).proficienciesGained || {}).skills);
    if (sk.count){
      h += '<div class="cb-dim">' + cbEsc(c2.name) + ' gives ' + sk.count + ' skill' + (sk.count === 1 ? '' : 's') + '.</div>'
        + cbChecks(sk.from.map(k => ({ value: i + '||' + k, label: SKT_SKILL_LABEL[k] })), ((p.entry || {}).skills || []).map(k => i + '||' + k), sk.count, 'cb-mcskill');
    }
  });
  h += '</div>';
  const taken = new Set(parts.map(p => p.key));
  if (first.level > 1){
    h += '<label class="cb-f">Add a class<select class="cb-sel" data-cb-mcadd><option value="">Choose…</option>'
      + R.classes.filter(c => !taken.has(c.key)).map(c => {
          // Both ends of it: the new class's prerequisite and every class the
          // character already has (a fighter with INT 8 can't become a wizard,
          // and a wizard with STR 8 and DEX 8 can't become a fighter).
          const need = [c.name].concat(parts.map(p => p.cls)).filter(n => !sktMulticlassOk(R, n, ab));
          return '<option value="' + cbEsc(c.name) + '"' + (need.length ? ' disabled' : '') + '>' + cbEsc(c.name) + (need.length ? ' — needs ' + cbEsc([...new Set(need)].map(n => sktMulticlassNeedText(R, n)).join('; ')) : '') + '</option>';
        }).join('') + '</select></label>'
      + '<div class="cb-dim">Multiclassing needs a score of 13 in each class’s main ability — this class’s and the new one’s.</div>';
  } else h += '<div class="cb-dim">Raise the character’s level on Basics to add another class.</div>';
  return h;
}
// Keep the classes' levels within the character's: the first class always
// has at least one.
function cbFitLevels(b){
  b.multi = (b.multi || []).filter(m => m && m.cls && m.cls !== b.cls);
  let over = b.multi.reduce((n, m) => n + Math.max(1, +m.level || 1), 0) - ((b.level || 1) - 1);
  for (let i = b.multi.length - 1; i >= 0 && over > 0; i--){
    const m = b.multi[i], cut = Math.min(over, Math.max(1, +m.level || 1));
    if (cut >= m.level) { b.multi.splice(i, 1); over -= m.level; }
    else { m.level -= cut; over -= cut; }
  }
}

// A lower level takes away what the lost levels brought, as D&D Beyond does:
// the feat or improvement of a slot no longer reached, a subclass chosen too
// early now, invocations and other options past the count or whose
// prerequisite went with the level (prerequisite first, then the latest
// picked), spells above the new spell level or past the count, expertise,
// masteries and languages past theirs, and hit point rolls for levels gone.
// It only ever removes; a raised level adds nothing. Returns what went, for
// a one-line note. Before this a level lowered kept all of it, flagged.
function cbTrimToLevel(b){
  const R = CB.R, gone = [];
  cbFitLevels(b);
  const parts = sktClassLevels(b, R);
  // Slots no longer reached.
  const slots = new Set(sktAsiSlots(b, R).map(x => x.key));
  Object.keys(b.asi || {}).forEach(k => { if (!slots.has(String(k))){ const pk = b.asi[k]; if (pk && pk.type === 'feat' && pk.feat) gone.push(pk.feat); delete b.asi[k]; } });
  // A subclass before its level.
  const cls = sktRulesClass(R, b.cls);
  if (cls && b.subclass && parts[0].level < cls.subclassLevel){ gone.push(b.subclass); b.subclass = ''; b.subclassPick = ''; }
  (b.multi || []).forEach(m => { const c2 = sktRulesClass(R, m.cls); if (c2 && m.subclass && (+m.level || 1) < c2.subclassLevel){ gone.push(m.subclass); m.subclass = ''; m.subclassPick = ''; } });
  // Invocations, maneuvers, metamagic, fighting styles, infusions.
  const ch = {}; sktOptionalChoices(b, R).forEach(o => { ch[o.name] = o; });
  Object.keys(b.optional || {}).forEach(name => {
    const o = ch[name]; let have = (b.optional[name] || []).slice();
    for (let again = true; again;){
      again = false;
      for (const n of have){
        const x = o && o.kind !== 'feat' && R.optional.find(y => y.name === n);
        const q = x && sktOptionalPrereq(R, Object.assign({}, b, { optional: Object.assign({}, b.optional, { [name]: have }) }), x);
        if (q && !q.ok){ have = have.filter(v => v !== n); gone.push(n); again = true; break; }
      }
    }
    const max = o ? o.count : 0;
    if (have.length > max){ gone.push(...have.slice(max)); have = have.slice(0, max); }
    b.optional[name] = have;
  });
  // Spells, each casting class.
  const lvlOf = n => (sktRulesSpell(R, n) || {}).level || 0;
  const fit = (lst, key, n, maxLv) => {
    let a = (lst[key] || []).slice(), before = a.length, out = [];
    if (maxLv != null) a = a.filter(x => { const ok = lvlOf(x) <= maxLv; if (!ok) out.push(x); return ok; });
    if (n != null && a.length > n && sktRuleOn('spellLimits')){ out.push(...a.slice(n)); a = a.slice(0, n); }
    if (a.length !== before){ lst[key] = a; gone.push(...out); }
  };
  const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
  const casting = new Set();
  if (sc) (sc.classes || [{ primary: true, sc, entry: null }]).forEach(x => {
    const sx = x.sc, lst = x.primary ? b : x.entry; if (!lst) return;
    casting.add(x.primary ? '' : lst);
    fit(lst, 'cantrips', sx.cantrips || 0, null);
    if (sx.spellbook) fit(lst, 'spellbook', sx.spellbook, sx.maxSpellLevel);
    fit(lst, 'spells', (sx.prepared || sx.known || 0), sx.maxSpellLevel);
    if (sx.spellbook && (lst.spellbook || []).length) lst.spells = (lst.spells || []).filter(n => lst.spellbook.includes(n));
  });
  // A class that no longer casts at all (an Eldritch Knight back to 2nd).
  [b].concat(b.multi || []).forEach(lst => { if (casting.has(lst === b ? '' : lst)) return;
    ['cantrips', 'spells', 'spellbook'].forEach(k => { if ((lst[k] || []).length){ gone.push(...lst[k]); lst[k] = []; } }); });
  { const ms = sktMagicalSecrets(b, R), was = (b.secrets || []).length; b.secrets = ms ? (b.secrets || []).filter(n => ms.options.includes(n)).slice(0, ms.count) : []; if (b.secrets.length < was) gone.push('Magical Secrets'); }
  { const arc = new Set(sktArcanumLevels(b, R).map(String)); Object.keys(b.arcanum || {}).forEach(k => { if (!arc.has(String(k))){ gone.push(b.arcanum[k]); delete b.arcanum[k]; } }); }
  // Expertise, masteries, languages, a subclass's skill and weapon picks.
  const trim = (key, n, what) => { const a = b[key] || []; if (a.length > n){ gone.push(...a.slice(n).map(x => SKT_SKILL_LABEL[x] || _sktTitle(x))); b[key] = a.slice(0, n); } };
  trim('expertise', cbExpertiseCount()); trim('masteries', cbMasteryCount()); trim('languages', cbLanguageCount());
  { const live = new Set(); sktProfChoices(b, R).forEach(c => { live.add(c.feature); if (c.picked.length > c.count){ b.profPicks[c.feature][c.kind] = c.picked.slice(0, c.count); } });
    Object.keys(b.profPicks || {}).forEach(k => { if (!live.has(k)) delete b.profPicks[k]; }); }
  // Hit point rolls for levels no longer had.
  if (b.hp && b.hp.rolls) Object.keys(b.hp.rolls).forEach(k => {
    const at = String(k).split('@'), part = at.length > 1 ? parts.find(q => q.key === at[0]) : parts[0], n = +(at.length > 1 ? at[1] : at[0]);
    if (!part || n > part.level) delete b.hp.rolls[k];
  });
  return gone;
}
function cbTrimNote(gone, hp){
  if ((!gone.length && !hp) || typeof showToast !== 'function') return;
  const uniq = [...new Set(gone)];
  showToast('Level ' + CB.build.level + ': ' + [hp, uniq.length ? 'took off ' + (uniq.length > 4 ? uniq.slice(0, 4).join(', ') + ' and ' + (uniq.length - 4) + ' more' : uniq.join(', ')) : ''].filter(Boolean).join(' · '));
}
// Hit points entered by hand, the level changed here (not by Level up, which
// asks for the new level's die): what the average comes to between the two
// levels — the die, the Constitution modifier, Tough — off or on, and the
// number still the player's to change. Namroc went from level 6 to 5 (the
// Deck of Many Things) and kept his 55.
function cbManualHpToLevel(b, from){
  if (!b.hp || b.hp.method !== 'manual' || !(+b.hp.manual > 0) || !CB.R || !(from > 0) || from === b.level || typeof sktComputeCharacter !== 'function') return '';
  const avg = lv => { try { return +sktComputeCharacter(Object.assign({}, b, { level: lv, hp: { method: 'average', rolls: {} } }), CB.R).hpMax || 0; } catch(e){ return 0; } };
  const a0 = avg(from), a1 = avg(b.level); if (!a0 || !a1) return '';
  const was = Math.floor(+b.hp.manual), now = Math.max(1, was + a1 - a0);
  b.hp = Object.assign({}, b.hp, { manual: now });
  return 'hit points ' + was + ' → ' + now + ' (the average a level; change it under Hit points)';
}

CB_RENDER.species = () => {
  const b = CB.build, R = CB.R;
  const sp = sktRulesSpecies(R, b.species);
  // Each species' picture, as D&D Beyond shows them (loaded once).
  if (!CB.spImg && !CB.spImgLoading && typeof sktSpeciesImages === 'function'){
    CB.spImgLoading = true;
    sktSpeciesImages().then(m => { if (!CB) return; CB.spImg = m; if (CB.step === 'species') cbRender(); });
  }
  const pic = (name, source) => CB.spImg ? CB.spImg.get(name, source) : '';
  const face = (name, source) => CB.spImg ? CB.spImg.portrait(name, source) : '';
  let html = '<h3>Species</h3>' + cbBookCards(R.species, b.species, 'cb-species',
    s => (typeof s.speed === 'number' ? s.speed : (s.speed && s.speed.walk) || 30) + ' ft' + (s.darkvision ? ' · darkvision' : ''),
    s => (s.entries || []).filter(e => e && e.name && !/^(Age|Size|Speed|Languages?|Creature Type|Alignment|Darkvision|Ability Score Increase)$/i.test(e.name)).map(e => e.name).slice(0, 3).join(' · '),
    s => face(s.name, s.source)) + cbBooksToggle();
  if (!sp) return html;
  const hero = pic(sp.name, sp.source);
  if (hero) html += '<figure class="cb-sp-hero has-img">' + cbArtImg(hero, sp.name, true) + '<figcaption>' + cbEsc(sp.name) + '</figcaption></figure>';
  const subs = sp.subraces.filter(s => sktBookOk(b, s) || s.name === b.subspecies);
  if (subs.length){
    // A subrace's own picture where the art pack has one ("Elf (High)").
    const subPic = s => { const p = CB.spImg ? CB.spImg.portrait(sp.name + ' (' + s.name + ')', s.source) : ''; return p && p !== hero && p !== face(sp.name, sp.source) ? p : ''; };
    // Optional variants: the standard species is a choice too, and the one
    // made until another is picked.
    const std = sp.subraceOptional ? [{ value: '-', label: 'Standard ' + sp.name, sub: 'no variant' }] : [];
    html += '<h4>' + (sp.subraceOptional ? 'Variant (optional)' : R.edition === '2014' ? 'Subrace' : 'Lineage') + '</h4>'
      + cbCards(std.concat(subs.map(s => ({ value: s.name, label: sktSubName(sp, s), sub: s.core === false ? s.source : '', img: subPic(s) }))), b.subspecies || (sp.subraceOptional ? '-' : ''), 'cb-subspecies');
  }
  // 2024 lineages that live in additionalSpells (Elf, Gnome, Tiefling).
  const lineages = (R.edition === '2024' && Array.isArray(sp.additionalSpells) && sp.additionalSpells.length > 1)
    ? sp.additionalSpells.map(x => x.name).filter(Boolean) : [];
  if (lineages.length){
    html += '<h4>Lineage</h4>' + cbCards(lineages.map(n => ({ value: n, label: n })), b.speciesChoice.lineage, 'cb-lineage');
  }
  // Draconic ancestry, or the damage resistance the species lets you pick.
  const rc = sktSpeciesResistChoice(sp, sktSpeciesSub(sp, b));
  if (rc){
    const cur = rc.kind === 'ancestry' ? b.speciesChoice.ancestry : b.speciesChoice.resist;
    html += '<h4>' + (rc.kind === 'ancestry' ? 'Draconic ancestry' : 'Damage resistance') + '</h4>'
      + cbCards(rc.options.map(o => ({ value: o.name, label: _sktTitle(o.name), sub: rc.kind === 'ancestry' ? _sktTitle(o.damage) : '' })), cur, rc.kind === 'ancestry' ? 'cb-ancestry' : 'cb-spresist');
  }
  // Small or Medium, where the species leaves it to you (2024 Human, Tiefling, Aasimar).
  if (Array.isArray(sp.size) && sp.size.length > 1){
    const cur = sp.size.includes(b.size) ? b.size : (sp.size.includes('M') ? 'M' : sp.size[0]);
    const NAME = { T: 'Tiny', S: 'Small', M: 'Medium', L: 'Large' };
    html += '<h4>Size</h4><div class="cb-seg">' + sp.size.map(z => '<button class="' + (cur === z ? 'on' : '') + '" data-cb-size="' + z + '">' + NAME[z] + '</button>').join('') + '</div>';
  }
  // Choosable ability increases (2014: Half-Elf, Variant Human…).
  const sub = sktSpeciesSub(sp, b);
  if (R.edition === '2014'){
    html += '<label class="cb-inline cb-tasha"><input type="checkbox" data-cb-customorigin' + ((b.speciesChoice || {}).customOrigin ? ' checked' : '') + '> Customizing Your Origin (Tasha’s): place the ability increases yourself</label>';
  }
  const ch = R.edition === '2014' ? sktSpeciesAsiChoice(sp, sub, b) : null;
  if (ch && ch.flex){
    // Monsters of the Multiverse and later: +2 and +1, or three +1s, anywhere.
    const mode = b.speciesChoice.asiMode || '21', inc = b.speciesAsi || {};
    html += '<h4>Ability increases</h4><div class="cb-dim">Increase one score by 2 and another by 1, or three scores by 1.</div>'
      + '<div class="cb-seg"><button class="' + (mode === '21' ? 'on' : '') + '" data-cb-spmode="21">+2 / +1</button><button class="' + (mode === '111' ? 'on' : '') + '" data-cb-spmode="111">+1 / +1 / +1</button></div>';
    if (mode === '21'){
      const two = Object.keys(inc).find(k => inc[k] === 2) || '', one = Object.keys(inc).find(k => inc[k] === 1) || '';
      const sel = (amt, cur) => '<select class="cb-sel" data-cb-spflex="' + amt + '"><option value="">—</option>'
        + SKT_ABS.map(k => '<option value="' + k + '"' + (cur === k ? ' selected' : '') + '>' + cbAbLabel(k) + '</option>').join('') + '</select>';
      html += '<div class="cb-row"><label class="cb-f">+2' + sel(2, two) + '</label><label class="cb-f">+1' + sel(1, one) + '</label></div>';
    } else {
      html += cbChecks(SKT_ABS.map(k => ({ value: k, label: cbAbLabel(k) })), Object.keys(inc), 3, 'cb-spasi');
    }
  } else if (ch){
    const picked = Object.keys(b.speciesAsi || {});
    html += '<h4>Ability increases</h4><div class="cb-dim">Choose ' + ch.count + ' to increase by ' + ch.amount + '.</div>'
      + cbChecks(ch.from.map(k => ({ value: k, label: cbAbLabel(k) })), picked, ch.count, 'cb-spasi');
  }
  // Species skill picks.
  const skillPick = cbSpeciesSkillChoice(sp, sub);
  if (skillPick){
    html += '<h4>Skills</h4><div class="cb-dim">Choose ' + skillPick.count + '.</div>'
      + cbChecks(skillPick.from.map(k => ({ value: k, label: SKT_SKILL_LABEL[k] })), b.speciesSkills || [], skillPick.count, 'cb-spskill');
  }
  // A bonus feat: 2014 Variant Human; 2024 Human (Versatile, an origin feat).
  if (cbSpeciesFeatSlot(R, sp, sub)){
    const others = new Set(sktBuildFeatNames(Object.assign({}, b, { originFeat: '' }), R));
    // Taken at 1st level, so its prerequisites are checked there, the same
    // way the level-up picker checks its own. A 2014 Variant Human was offered
    // every feat in the books: War Caster for a fighter, Bountiful Luck (a
    // halfling's) for a human, feats that need 4th level.
    const pre = f => sktFeatPrereq(R, Object.assign({}, b, { level: 1 }), f, CB.rec);
    const pool = R.feats.filter(f => (R.edition === '2014' ? true : f.category === 'O') && (sktBookOk(b, f) || f.name === b.originFeat)
      && (f.repeatable || f.name === b.originFeat || !others.has(f.name))
      && (b.showAllFeats || f.name === b.originFeat || pre(f).ok));
    const anyPre = R.feats.some(f => (R.edition === '2014' || f.category === 'O') && f.prerequisite);
    html += '<h4>' + (R.edition === '2024' ? 'Versatile — an origin feat' : 'Feat') + '</h4>'
      + cbFeatPicker({ key: 'origin', attr: 'cb-originfeat', val: '', pool, cur: b.originFeat, pre })
      + (anyPre ? '<label class="cb-inline"><input type="checkbox" data-cb-qualified' + (b.showAllFeats ? '' : ' checked') + '> Only feats this character qualifies for</label>' : '');
    { const pf = b.originFeat && sktRulesFeat(R, b.originFeat), q = pf && pre(pf); if (q && q.text) html += '<div class="' + (q.ok ? 'cb-dim' : 'cb-warn') + '">Prerequisite: ' + cbEsc(q.text) + '</div>'; }
    html += (b.originFeat ? cbFeatChoicesHtml(b.originFeat) + cbFeatureText(sktRulesText((sktRulesFeat(R, b.originFeat) || {}).entries)) : '');
  }
  // One left from an earlier species, which this one doesn't give: it
  // counted on the sheet (a Goblin's Tough, 12 hit points) with nothing
  // here to show it or take it off.
  else if (b.originFeat) html += '<div class="cb-warn"><b>' + cbEsc(b.originFeat) + '</b> is still on this character from an earlier species. A ' + cbEsc(sub ? sub.name : sp.name) + ' has no origin feat of its own. '
    + '<button class="btn small" data-cb="drop-originfeat">Remove ' + cbEsc(b.originFeat) + '</button></div>';
  // The species' spells (a Tiefling's legacy, a High Elf's cantrip…).
  const spg = sktSpeciesSpellGrant(R, b);
  if (spg && spg.block) html += cbGrantHtml(spg, '@species', 'Spells');
  html += '<h4>Traits</h4>' + [sp].concat(sub ? [sub] : []).map(s => (s.entries || []).filter(e => e && e.name && e.entries && !(s === sp && sub && (sub.replaces || []).includes(sktRulesInline(e.name))))
    .map(e => '<div class="cb-feat"><b>' + cbEsc(sktRulesInline(e.name)) + '</b>' + cbFeatureText(sktRulesText(e.entries)) + '</div>').join('')).join('');
  return html;
};
// Whether the species has a feat of the player's choosing: a 2024 Human's
// Versatile; a 2014 Variant Human, or one whose traits give any feat.
function cbSpeciesFeatSlot(R, sp, sub){
  if (!sp) return false;
  return R.edition === '2014' ? !!((sub && /variant/i.test(sub.name)) || cbSpeciesGivesFeat(sp, sub)) : sp.name === 'Human';
}
function cbSpeciesGivesFeat(sp, sub){
  return [sp, sub].some(s => s && (s.feats || []).some(f => f && f.any));
}
function cbSpeciesSkillChoice(sp, sub){
  for (const list of [sub && sub.skills, (sub && (sub.overrides || []).includes('skills')) ? null : sp.skills]){
    for (const s of (list || [])){
      if (s.any) return { from: Object.keys(SKT_SKILLS), count: s.any };
      if (s.choose) return { from: (s.choose.from || []).map(sktSkillKey).filter(Boolean), count: s.choose.count || 1 };
    }
  }
  // 2024 Human: Skillful (one skill); 2024 Elf: Keen Senses (one of three).
  if (CB.R.edition === '2024' && sp.name === 'Human') return { from: Object.keys(SKT_SKILLS), count: 1 };
  if (CB.R.edition === '2024' && sp.name === 'Elf') return { from: ['insight', 'perception', 'survival'], count: 1 };
  // Eberron's Khoravar (the 2024 half-elf): Skill Versatility, one skill (or tool).
  if (sp.name === 'Khoravar' && (sp.entries || []).some(e => e && e.name === 'Skill Versatility')) return { from: Object.keys(SKT_SKILLS), count: 1 };
  return null;
}

CB_RENDER.background = () => {
  const b = CB.build, R = CB.R;
  const bg = sktBuildBackground(R, b);
  const skillsOf = x => (x.skills || []).flatMap(o => Object.keys(o).filter(k => o[k] === true).map(k => SKT_SKILL_LABEL[sktSkillKey(k)] || k));
  const featOf = x => [].concat(...((x.feats || []).map(o => Object.keys(o)))).map(k => _sktTitle(String(k).split(/[|;]/)[0])).join(', ');
  const abOf = x => { const w = Array.isArray(x.ability) && ((x.ability[0] || {}).choose || {}).weighted; return w ? w.from.map(k => k.toUpperCase()).join('/') : ''; };
  let html = '<h3>Background</h3>' + cbBookCards(R.backgrounds, b.background, 'cb-bg', x => skillsOf(x).join(', '), x => [featOf(x), abOf(x)].filter(Boolean).join(' · '))
    + cbCards([{ value: SKT_CUSTOM_BG, label: 'Custom background', sub: 'your own' }], b.background, 'cb-bg') + cbBooksToggle();
  if (b.background === SKT_CUSTOM_BG) html += cbCustomBgHtml();
  if (!bg) return html;
  if (bg.adapted){
    const a = b.bgAdapt || {}, ownFeat = ((sktRulesBackground(R, b.background) || {}).feats || []).length > 0;
    html += '<div class="cb-custombg"><div class="cb-dim">' + cbEsc(bg.name) + ' is a 2014 background. The 2024 rules give every background three abilities to increase'
      + (ownFeat ? '' : ' and an origin feat') + ' — choose them here.</div>'
      + '<h4>Three abilities</h4>' + cbChecks(SKT_ABS.map(k => ({ value: k, label: cbAbLabel(k) })), a.abilities || [], 3, 'cb-bgadab');
    if (!ownFeat) html += '<h4>Origin feat</h4>' + cbFeatPicker({ key: 'bgadapt', attr: 'cb-bgadfeat', val: '1', pool: R.feats.filter(f => f.category === 'O' && sktBookOk(b, f)), cur: a.feat })
      + (a.feat ? cbFeatureText(sktRulesText((sktRulesFeat(R, a.feat) || {}).entries)) : '');
    html += '</div>';
  }
  if (R.edition === '2024' && Array.isArray(bg.ability)){
    const from = ((bg.ability[0] || {}).choose || {}).weighted ? bg.ability[0].choose.weighted.from : SKT_ABS;
    const mode = b.bgAsiMode || '21';
    html += '<h4>Ability increases</h4><div class="cb-dim">Increase one of these by 2 and another by 1, or all three by 1.</div>'
      + '<div class="cb-seg"><button class="' + (mode === '21' ? 'on' : '') + '" data-cb-bgmode="21">+2 / +1</button><button class="' + (mode === '111' ? 'on' : '') + '" data-cb-bgmode="111">+1 / +1 / +1</button></div>';
    if (mode === '21'){
      const plus2 = Object.keys(b.bgAsi).find(k => b.bgAsi[k] === 2) || '';
      const plus1 = Object.keys(b.bgAsi).find(k => b.bgAsi[k] === 1) || '';
      const opt = (sel, not) => from.map(k => '<option value="' + k + '"' + (sel === k ? ' selected' : '') + (k === not ? ' disabled' : '') + '>' + cbAbLabel(k) + '</option>').join('');
      html += '<div class="cb-row"><label class="cb-f">+2<select class="cb-sel" data-cb-bg2><option value="">—</option>' + opt(plus2, plus1) + '</select></label>'
            + '<label class="cb-f">+1<select class="cb-sel" data-cb-bg1><option value="">—</option>' + opt(plus1, plus2) + '</select></label></div>';
    } else {
      html += '<div class="cb-dim">' + from.map(cbAbLabel).join(', ') + ' each +1.</div>';
    }
    const feat = sktBuildFeatNames({ ...b, originFeat: '', asi: {} }, R)[0];
    if (feat) html += '<h4>Origin feat — ' + cbEsc(feat) + '</h4>' + cbFeatChoicesHtml(feat) + cbFeatureText(sktRulesText((sktRulesFeat(R, feat) || {}).entries), false);
  }
  if (R.edition === '2014' && Array.isArray(bg.feats) && bg.feats.length){
    const names = bg.feats.map(o => _sktTitle(String(Object.keys(o).find(k => o[k] === true) || '').split('|')[0]));
    const feat = names[Math.min(Math.max(0, +b.bgFeat || 0), names.length - 1)];
    html += '<h4>Feat — ' + (names.length > 1 ? '<select class="cb-sel" data-cb-bgfeat>' + names.map((n, i) => '<option value="' + i + '"' + (n === feat ? ' selected' : '') + '>' + cbEsc(n) + '</option>').join('') + '</select>' : cbEsc(feat)) + '</h4>'
      + (feat ? cbFeatChoicesHtml(feat) + cbFeatureText(sktRulesText((sktRulesFeat(R, feat) || {}).entries), false) : '');
  }
  html += '<div class="cb-note">Skills: ' + cbEsc(skillsOf(bg).join(', ') || '—') + '</div>';
  html += _sktTraitsHtml(bg.entries);
  return html;
};
// Your own background: a name, two skills, tools or languages, a feature
// (2014); three abilities, an origin feat, a tool (2024); a kit borrowed
// from a printed background, or the gold instead.
function cbCustomBgHtml(){
  const b = CB.build, R = CB.R, c = b.customBg || {};
  const ARTS = Object.values(SKT_TOOL_SETS).reduce((a, x) => a.concat(x), []).concat(["Disguise Kit", "Forgery Kit", "Herbalism Kit", "Navigator's Tools", "Poisoner's Kit", "Thieves' Tools"]).sort();
  let h = '<div class="cb-custombg"><label class="cb-f">Name<input data-cb-cbg="name" value="' + cbEsc(c.name || '') + '" placeholder="Sailor, Smuggler, Hermit-monk…" maxlength="40"></label>';
  h += '<h4>Two skills</h4>' + cbChecks(Object.keys(SKT_SKILLS).map(k => ({ value: k, label: SKT_SKILL_LABEL[k] })), c.skills || [], 2, 'cb-cbgskill');
  if (R.edition === '2024'){
    h += '<h4>Three abilities</h4><div class="cb-dim">The ones your background increases.</div>' + cbChecks(SKT_ABS.map(k => ({ value: k, label: cbAbLabel(k) })), c.abilities || [], 3, 'cb-cbgab');
    h += '<h4>Origin feat <span class="cb-dim">optional</span></h4>' + cbFeatPicker({ key: 'custombg', attr: 'cb-cbg', val: 'feat', pool: R.feats.filter(f => f.category === 'O' && sktBookOk(b, f)), cur: c.feat, none: 'No feat' })
      + (c.feat ? cbFeatureText(sktRulesText((sktRulesFeat(R, c.feat) || {}).entries)) : '');
    h += '<h4>A tool</h4>' + cbChecks(ARTS, c.tools || [], 1, 'cb-cbgtool');
  } else {
    const n = (c.tools || []).length + (+c.languages || 0);
    h += '<h4>Two tools or languages</h4><div class="cb-dim">Tools here; each language you take instead is picked on the Skills step.</div>'
      + '<label class="cb-f">Languages<select class="cb-sel" data-cb-cbg="languages">' + [0, 1, 2].map(k => '<option' + ((+c.languages || 0) === k ? ' selected' : '') + '>' + k + '</option>').join('') + '</select></label>'
      + cbChecks(ARTS, c.tools || [], 2 - (+c.languages || 0), 'cb-cbgtool');
    h += '<label class="cb-f">Feature (borrowed from a printed background)<select class="cb-sel" data-cb-cbg="feature"><option value="">Choose…</option>'
      + R.backgrounds.filter(x => sktBookOk(b, x) && (x.entries || []).some(e => e && /^Feature:/i.test(e.name || ''))).map(x => '<option value="' + cbEsc(x.name) + '"' + (c.feature === x.name ? ' selected' : '') + '>' + cbEsc(((x.entries || []).find(e => e && /^Feature:/i.test(e.name || '')) || {}).name.replace(/^Feature:\s*/i, '')) + ' (' + cbEsc(x.name) + ')</option>').join('') + '</select></label>';
  }
  h += '<label class="cb-f">Equipment<select class="cb-sel" data-cb-cbg="equipment"><option value="">' + (R.edition === '2024' ? '50 gp' : '10 gp') + ' instead</option>'
    + R.backgrounds.filter(x => sktBookOk(b, x) && (x.equipment || []).length).map(x => '<option value="' + cbEsc(x.name) + '"' + (c.equipment === x.name ? ' selected' : '') + '>' + cbEsc(x.name) + '’s kit</option>').join('') + '</select></label>';
  return h + '</div>';
}
function _sktTraitsHtml(entries){
  return (entries || []).filter(e => e && typeof e === 'object' && e.name && e.entries && !/^(Skill|Tool|Language|Equipment|Ability|Feat)/i.test(e.name))
    .map(e => '<div class="cb-feat"><b>' + cbEsc(sktRulesInline(e.name)) + '</b>' + cbFeatureText(sktRulesText(e.entries)) + '</div>').join('');
}

// The standard array (or the matching point buy) in the class's order.
function cbSuggestScores(b){
  const order = SKT_ABILITY_ORDER[String(b.cls || '').toLowerCase()] || SKT_ABS;
  if (b.abilities.method !== 'array' && b.abilities.method !== 'pointbuy') b.abilities.method = 'array';
  b.abilities.assign = {};
  order.forEach((k, i) => { b.abilities.base[k] = SKT_STANDARD_ARRAY[i]; if (b.abilities.method === 'array') b.abilities.assign[k] = i; });
}
function cbQuickPrereqOk(x, b){
  const ps = x.prerequisite || [];
  if (!ps.length) return true;
  // A level in a named class counts that class's levels ("6th-level
  // artificer"); an infusion's item is only what it goes on.
  const lvl = p => {
    const c = typeof p.level === 'object' && p.level.class;
    if (!c) return b.level || 1;
    const part = CB.R ? sktClassLevels(b, CB.R).find(q => q.key === String(c.name).toLowerCase()) : null;
    return part ? part.level : 0;
  };
  return ps.some(p => Object.keys(p).every(k => k === 'item' || (k === 'level' && lvl(p) >= (typeof p.level === 'object' ? p.level.level : p.level))));
}
// Quick Build: every choice still open gets a sensible answer — the class's
// best scores, the skills its abilities favour, the first options where
// there is no better guide. Nothing already chosen changes.
// Quick build's spell picks: the ones players commonly take, damage cantrips
// first (a cleric gets Sacred Flame, not Mending), then the rest of the class
// list with the core book's first. Picks were alphabetical before.
const CB_SPELL_PREF = ['Eldritch Blast', 'Fire Bolt', 'Sacred Flame', 'Toll the Dead', 'Vicious Mockery', 'Starry Wisp', 'Sorcerous Burst', 'Produce Flame', 'Shillelagh', 'Mind Sliver', 'Ray of Frost', 'Thorn Whip',
  'Guidance', 'Minor Illusion', 'Prestidigitation', 'Mage Hand', 'Light', 'Thaumaturgy', 'Druidcraft', 'Message', 'Spare the Dying', 'Shocking Grasp', 'Chill Touch', 'Elementalism', 'Mending', 'Resistance',
  'Shield', 'Magic Missile', 'Healing Word', 'Cure Wounds', 'Bless', 'Guiding Bolt', 'Sleep', 'Detect Magic', 'Faerie Fire', 'Hex', 'Hunter\'s Mark', 'Thunderwave', 'Command', 'Silvery Barbs', 'Divine Smite',
  'Absorb Elements', 'Find Familiar', 'Mage Armor', 'Entangle', 'Goodberry', 'Dissonant Whispers', 'Tasha\'s Hideous Laughter', 'Shield of Faith', 'Protection from Evil and Good', 'Feather Fall', 'Burning Hands',
  'Chromatic Orb', 'Heroism', 'Sanctuary', 'Charm Person', 'Disguise Self', 'Hellish Rebuke', 'Armor of Agathys', 'Searing Smite', 'Ensnaring Strike', 'Inflict Wounds', 'Speak with Animals', 'Fog Cloud', 'Longstrider', 'Comprehend Languages', 'Identify',
  'Misty Step', 'Spiritual Weapon', 'Hold Person', 'Scorching Ray', 'Shatter', 'Web', 'Invisibility', 'Lesser Restoration', 'Aid', 'Pass without Trace', 'Moonbeam', 'Silence', 'Suggestion', 'Mirror Image',
  'Spike Growth', 'Heat Metal', 'Prayer of Healing', 'Flaming Sphere', 'Darkness', 'Blur', 'Find Steed', 'Enhance Ability', 'Barkskin', 'Detect Thoughts', 'See Invisibility',
  'Fireball', 'Counterspell', 'Spirit Guardians', 'Hypnotic Pattern', 'Haste', 'Revivify', 'Fly', 'Dispel Magic', 'Lightning Bolt', 'Mass Healing Word', 'Call Lightning', 'Conjure Animals', 'Slow',
  'Beacon of Hope', 'Hunger of Hadar', 'Summon Fey', 'Bestow Curse', 'Animate Dead', 'Speak with Dead', 'Leomund\'s Tiny Hut', 'Plant Growth', 'Remove Curse', 'Sending', 'Tongues',
  'Polymorph', 'Banishment', 'Greater Invisibility', 'Wall of Fire', 'Dimension Door', 'Guardian of Faith', 'Death Ward', 'Freedom of Movement', 'Conjure Woodland Beings', 'Ice Storm', 'Fire Shield', 'Stoneskin', 'Phantasmal Killer', 'Blight', 'Confusion', 'Divination', 'Arcane Eye',
  'Wall of Force', 'Synaptic Static', 'Cone of Cold', 'Greater Restoration', 'Mass Cure Wounds', 'Animate Objects', 'Hold Monster', 'Raise Dead', 'Telekinesis', 'Flame Strike', 'Bigby\'s Hand', 'Scrying', 'Dominate Person', 'Insect Plague', 'Steel Wind Strike', 'Teleportation Circle', 'Tree Stride', 'Holy Weapon',
  'Heal', 'Disintegrate', 'Chain Lightning', 'Mass Suggestion', 'Globe of Invulnerability', 'Heroes\' Feast', 'Sunbeam', 'True Seeing', 'Blade Barrier', 'Harm', 'Otto\'s Irresistible Dance', 'Wall of Ice', 'Contingency', 'Wind Walk',
  'Forcecage', 'Plane Shift', 'Teleport', 'Regenerate', 'Fire Storm', 'Finger of Death', 'Reverse Gravity', 'Resurrection', 'Simulacrum', 'Etherealness', 'Prismatic Spray',
  'Maze', 'Feeblemind', 'Befuddlement', 'Sunburst', 'Holy Aura', 'Dominate Monster', 'Earthquake', 'Incendiary Cloud', 'Mind Blank', 'Animal Shapes', 'Clone',
  'Wish', 'Mass Heal', 'Foresight', 'Meteor Swarm', 'True Polymorph', 'Power Word Kill', 'Time Stop', 'Gate', 'True Resurrection', 'Shapechange', 'Psychic Scream'];
const CB_SPELL_RANK = new Map(CB_SPELL_PREF.map((n, i) => [n.toLowerCase(), i]));
const CB_DAMAGE_CANTRIPS = new Set(CB_SPELL_PREF.slice(0, 12).map(n => n.toLowerCase()));
// Cantrips: two that deal damage, then the useful others, then the rest.
function cbCantripPref(R, names){
  const all = cbBySpellPref(R, names), dmg = all.filter(n => CB_DAMAGE_CANTRIPS.has(n.toLowerCase()));
  const lead = dmg.slice(0, 2);
  return lead.concat(all.filter(n => !lead.includes(n) && !CB_DAMAGE_CANTRIPS.has(n.toLowerCase())), dmg.slice(2));
}
function cbBySpellPref(R, names){
  const rank = n => { const r = CB_SPELL_RANK.get(String(n).toLowerCase()); if (r != null) return r; const s = sktRulesSpell(R, n); return 10000 + (s && s.core ? 0 : 5000); };
  return names.slice().sort((x, y) => rank(x) - rank(y) || String(x).localeCompare(String(y)));
}
function cbQuickBuild(){
  const b = CB.build, R = CB.R;
  const pickCore = list => list.filter(x => x.core !== false)[0];
  if (!b.cls) b.cls = 'Fighter';
  const cls = sktRulesClass(R, b.cls);
  const order = SKT_ABILITY_ORDER[cls.key] || SKT_ABS;
  if (!b.species){ const sp = R.species.find(s => s.name === 'Human') || pickCore(R.species); b.species = sp.name; }
  const sp = sktRulesSpecies(R, b.species);
  // Only a species that needs one gets a subrace (an elf, a dwarf). One whose
  // variants are optional — a Half-Elf's Sword Coast descents, the Variant
  // Human, a Tiefling's bloodlines — stays the standard species, as D&D
  // Beyond makes it. This used to give every quick-built Half-Elf "Aquatic
  // Elf Descent" from another book.
  if (sp.subraces.length && !sp.subraceOptional && !b.subspecies) b.subspecies = (sp.subraces.find(s => s.core !== false) || sp.subraces[0]).name;
  { const rc = sktSpeciesResistChoice(sp, sktSpeciesSub(sp, b));
    if (rc && !sktSpeciesResist(sp, sktSpeciesSub(sp, b), b)){ b.speciesChoice = b.speciesChoice || {}; b.speciesChoice[rc.kind === 'ancestry' ? 'ancestry' : 'resist'] = rc.options[0].name; } }
  if (!b.background){
    // A background whose skills the class's abilities like.
    const score = bg => (bg.skills || []).reduce((n, o) => n + Object.keys(o).filter(k => o[k] === true).reduce((m, k) => { const sk = sktSkillKey(k); return m + (sk ? 6 - order.indexOf(SKT_SKILLS[sk]) : 0); }, 0), 0);
    // Not one whose feat the character already has (Alert at 4th level, then
    // the Criminal's Alert again), unless that feat can be taken twice.
    const have = new Set(sktBuildFeatNames(b, R).map(n => String(n).toLowerCase()));
    const dupFeat = bg => (bg.feats || []).some(o => Object.keys(o).some(k => { const n = _sktTitle(k.split('|')[0]), f = sktRulesFeat(R, n); return o[k] === true && have.has(n.toLowerCase()) && !(f && f.repeatable); }));
    const ok = R.backgrounds.filter(x => x.core !== false && !dupFeat(x));
    b.background = (ok.length ? ok : R.backgrounds.filter(x => x.core !== false)).sort((x, y) => score(y) - score(x))[0].name;
  }
  if (!b.name) b.name = 'New ' + cls.name;
  // Untouched scores: all 10s, nothing assigned, or the standard array still
  // in the order a new character starts with (STR 15 … CHA 8).
  const pristine = SKT_ABS.every(k => (b.abilities.base[k] || 10) === 10) || (b.abilities.method === 'array' && !Object.keys(b.abilities.assign || {}).length)
    || (b.abilities.method === 'array' && SKT_ABS.every((k, i) => b.abilities.base[k] === SKT_STANDARD_ARRAY[i]));
  if (pristine) cbSuggestScores(b);
  // A 2014 background in a 2024 build: the class's three best abilities and an origin feat.
  { const bg0 = sktRulesBackground(R, b.background);
    if (sktBgNeedsAdapt(R, bg0)){
      const a = b.bgAdapt = Object.assign({}, b.bgAdapt);
      if ((a.abilities || []).length < 3) a.abilities = order.slice(0, 3);
      if (!a.feat){ const f = R.feats.find(x => x.category === 'O' && /^(Alert|Tough|Lucky|Skilled)$/.test(x.name) && sktBookOk(b, x)) || R.feats.find(x => x.category === 'O' && sktBookOk(b, x)); if (f) a.feat = f.name; }
    } }
  const bg = sktBuildBackground(R, b);
  if (R.edition === '2024' && bg && Array.isArray(bg.ability) && !Object.keys(b.bgAsi || {}).length){
    const from = ((bg.ability[0] || {}).choose || {}).weighted ? bg.ability[0].choose.weighted.from : SKT_ABS;
    const best = order.filter(k => from.includes(k));
    b.bgAsiMode = '21'; b.bgAsi = {}; if (best[0]) b.bgAsi[best[0]] = 2; if (best[1]) b.bgAsi[best[1]] = 1;
  }
  const L = b.level || 1;
  if (L >= cls.subclassLevel && !b.subclass){ const s = cls.subclasses.find(x => x.core) || cls.subclasses[0]; if (s) b.subclass = s.shortName; }
  { const pk = sktSubclassSpellPick(sktRulesSubclass(cls, b.subclass)); if (pk && !pk.options.some(o => o.value === b.subclassPick)) b.subclassPick = pk.options[0].value; }
  // Fill what the to-do list still asks for, a few passes (one answer can open another).
  for (let pass = 0; pass < 4; pass++){
    const rec = sktComputeCharacter(b, R);
    const ab = sktBuildAbilities(b, R);
    const bySkill = list => list.slice().sort((x, y) => (ab[SKT_SKILLS[y]] || 0) - (ab[SKT_SKILLS[x]] || 0));
    // Species ability increases (2014).
    const sub = sktSpeciesSub(sp, b);
    const ach = R.edition === '2014' ? sktSpeciesAsiChoice(sp, sub, b) : null;
    if (ach && !Object.keys(b.speciesAsi || {}).length){
      b.speciesAsi = {};
      if (ach.flex){ b.speciesAsi[order[0]] = 2; b.speciesAsi[order[1]] = 1; }
      else order.filter(k => (ach.from || []).includes(k)).slice(0, ach.count).forEach(k => { b.speciesAsi[k] = ach.amount; });
    }
    const granted = new Set(Object.keys(rec.sheet.skillProf || {}).filter(k => !(b.skills || []).includes(k)));
    if ((b.skills || []).length < cls.skillChoice.count)
      b.skills = (b.skills || []).concat(bySkill(cls.skillChoice.from.filter(k => !granted.has(k) && !(b.skills || []).includes(k)))).slice(0, cls.skillChoice.count);
    const skp = cbSpeciesSkillChoice(sp, sub);
    if (skp && (b.speciesSkills || []).length < skp.count)
      b.speciesSkills = bySkill(skp.from.filter(k => !Object.keys(rec.sheet.skillProf || {}).includes(k) && !(b.skills || []).includes(k))).slice(0, skp.count);
    // A skill two fixed sources both give: another in its place.
    { const dups = cbDupSkills();
      if (dups.length && (b.replSkills || []).length < dups.length)
        b.replSkills = (b.replSkills || []).concat(bySkill(Object.keys(SKT_SKILLS).filter(k => !Object.keys(rec.sheet.skillProf || {}).includes(k) && !(b.skills || []).includes(k) && !(b.speciesSkills || []).includes(k) && !(b.replSkills || []).includes(k)))).slice(0, dups.length); }
    const ex = cbExpertiseCount();
    if (ex && (b.expertise || []).length < ex){
      const scholar = R.edition === '2024' && sktRulesClass(R, b.cls).key === 'wizard';
      b.expertise = bySkill(Object.keys(rec.sheet.skillProf || {}).filter(k => !scholar || ['arcana', 'history', 'investigation', 'medicine', 'nature', 'religion'].includes(k))).slice(0, ex);
    }
    const lc = cbLanguageCount();
    if (lc && (b.languages || []).length < lc){
      const known = (rec.sheet.languages || '').split(', ');
      b.languages = (b.languages || []).concat(sktLanguageOptions(R, b).filter(n => !known.includes(n))).slice(0, lc);
    }
    sktToolChoices(b, R).forEach(c => { b.toolPicks = b.toolPicks || {}; if ((b.toolPicks[c.key] || []).length < c.count) b.toolPicks[c.key] = c.options.slice(0, c.count); });
    { const ms = sktMagicalSecrets(b, R); if (ms && ms.picked.length < ms.count){ const known = new Set([].concat(b.spells || [], b.cantrips || [])); const lv = n => (sktRulesSpell(R, n) || {}).level || 0;
      // Another class's spells, the highest level first: what the feature is for.
      const other = ms.options.filter(n => !known.has(n) && !ms.picked.includes(n) && !sktSpellOnList(sktRulesSpell(R, n), 'Bard', b)).sort((x, y) => lv(y) - lv(x) || x.localeCompare(y));
      b.secrets = ms.picked.concat(other).slice(0, ms.count); } }
    sktFeatureSpellPicks(b, R).forEach(x => { if (x.picked.length < x.count && x.options.length){ b.featureSpells = Object.assign({}, b.featureSpells); b.featureSpells[x.feature] = (b.featureSpells[x.feature] || []).concat(x.options.filter(n => !x.picked.includes(n)).slice(0, x.count - x.picked.length)); } });
    sktArcanumLevels(b, R).forEach(lv => { if (!(b.arcanum || {})[lv]){ const o = sktArcanumOptions(b, R, lv)[0]; if (o){ b.arcanum = Object.assign({}, b.arcanum); b.arcanum[lv] = o; } } });
    sktProfChoices(b, R).forEach(c => {
      if (c.picked.length >= c.count) return;
      const known = Object.keys(sktComputeCharacter(b, R).sheet.skillProf || {});
      // Skills not already known first; if too few are left, the rest of the list.
      const opts = c.kind === 'skills' ? bySkill(c.options.filter(k => !known.includes(k))).concat(c.options.filter(k => known.includes(k))) : c.options;
      b.profPicks = Object.assign({}, b.profPicks); const p = b.profPicks[c.feature] = Object.assign({}, b.profPicks[c.feature]);
      p[c.kind] = c.picked.concat(opts.filter(k => !c.picked.includes(k))).slice(0, c.count);
    });
    // Ability Score Improvements: +2 to the class's best score (to 20), else spread.
    sktAsiSlots(b, R).forEach(s => {
      if (b.asi[s.key]) return;
      const cur = sktBuildAbilities(b, R);
      const k1 = order.find(k => cur[k] <= 18), inc = {};
      if (k1) inc[k1] = 2; else { const k2 = order.filter(k => cur[k] < 20).slice(0, 2); k2.forEach(k => { inc[k] = 1; }); }
      b.asi[s.key] = { type: 'asi', inc };
    });
    if ((R.edition === '2014' && sub && /variant/i.test(sub.name) || (R.edition === '2024' && sp.name === 'Human')) && !b.originFeat)
    { // One the background doesn't already give: a Criminal or Farmer human
      // got Alert twice, and a feat that isn't repeatable counts once.
      // Nor one taken at a level (in 2024 an origin feat can be).
      const owned = new Set([].concat(...((bg && bg.feats) || []).map(o => Object.keys(o))).map(k => String(k).split(/[|;]/)[0].trim().toLowerCase())
        .concat(sktBuildFeatNames(b, R).map(n => String(n).toLowerCase())));
      b.originFeat = (['Alert', 'Tough', 'Lucky', 'Skilled', 'Savage Attacker'].map(n => R.feats.find(f => f.name === n && (R.edition === '2014' || f.category === 'O')))
        .find(f => f && !owned.has(f.name.toLowerCase())) || {}).name || ''; }
    sktBuildChoices(b, R).forEach(c => {
      if (c.value) return;
      b.featureChoices = b.featureChoices || {};
      const used = Object.values(b.featureChoices);
      const same = / #\d+$/.test(c.feature) ? null : c.spec.options.find(o => used.includes(o.value));
      b.featureChoices[c.feature] = (same || (/ #\d+$/.test(c.feature) && c.spec.options.find(o => !used.includes(o.value))) || c.spec.options[0]).value;
    });
    sktOptionalChoices(b, R).forEach(o => {
      const have = (b.optional[o.name] || []);
      if (have.length >= o.count) return;
      // The handbook's first, then whatever the sources switched on allow
      // (an Arcane Archer's shots are Xanathar's, not the handbook's).
      const okBook = x => x.core !== false || sktBookOk(b, x) || (o.src && x.source === o.src);
      const byCore = (x, y) => (x.core === false) - (y.core === false);
      // A class's own style (Blessed Warrior is the paladin's) only for that class.
      const pool = (o.kind === 'feat' ? R.feats.filter(f => o.types.some(t => String(f.category).split(':')[0] === t.split(':')[0]) && (String(f.category) === 'FS' || o.types.includes(f.category)) && okBook(f))
                                      : R.optional.filter(x => (x.featureType || []).some(t => o.types.includes(t)) && okBook(x) && cbQuickPrereqOk(x, b))).sort(byCore);
      const pool2 = pool.length >= o.count || o.kind === 'feat' ? pool
        : R.optional.filter(x => (x.featureType || []).some(t => o.types.includes(t)) && cbQuickPrereqOk(x, b)).sort(byCore);
      b.optional[o.name] = have.concat(pool2.map(x => x.name).filter(n => !have.includes(n))).slice(0, o.count);
    });
    const mc = cbMasteryCount();
    if (mc && (b.masteries || []).length < mc){
      const kit = (rec.sheet.attacks || []).map(a => String(a.name).toLowerCase()).filter(n => R.items[n] && R.items[n].mastery);
      // Then the weapons it could pick up: a converted sheet lists only the
      // masteries it shows, and a kit has two or three weapons.
      const can = cbMasteryOptions(rec).map(n => n.toLowerCase());
      const more = ['longsword', 'shortsword', 'rapier', 'longbow', 'shortbow', 'handaxe', 'light crossbow', 'dagger', 'javelin', 'quarterstaff', 'spear', 'mace']
        .concat(can).filter(n => can.includes(n));
      b.masteries = [...new Set((b.masteries || []).concat(kit, more))].slice(0, mc);
    }
    // Spells: one of each level in turn, the highest first, so a high-level
    // caster has spells of every level (and a wizard's book has 3rd-level
    // spells for Signature Spells). Each casting class from its own list.
    const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
    if (sc) (sc.classes || [{ primary: true, sc, view: b, entry: null }]).forEach(x => {
      const s = x.sc, v = x.view || b, lst = x.primary ? b : x.entry;
      if (!lst) return;
      const always = sktBuildAlwaysPrepared(v, R);
      if ((lst.cantrips || []).length < s.cantrips) lst.cantrips = (lst.cantrips || []).concat(cbCantripPref(R, sktSpellOptions(R, v, 0).map(o => o.name)).filter(n => !(lst.cantrips || []).includes(n))).slice(0, s.cantrips);
      const pool = [], byLv = [];
      for (let lv = 1; lv <= s.maxSpellLevel; lv++) byLv[lv] = cbBySpellPref(R, sktSpellOptions(R, v, lv).map(o => o.name).filter(n => !always.includes(n)));
      for (let i = 0; byLv.some(l => l && l.length > i); i++) for (let lv = s.maxSpellLevel; lv >= 1; lv--) if (byLv[lv] && byLv[lv][i]) pool.push(byLv[lv][i]);
      if (s.spellbook && (lst.spellbook || []).length < s.spellbook) lst.spellbook = (lst.spellbook || []).concat(pool.filter(n => !(lst.spellbook || []).includes(n))).slice(0, s.spellbook);
      const want = s.prepared || s.known, src = s.spellbook ? lst.spellbook : pool;
      // A 2014 Eldritch Knight or Arcane Trickster: from its two schools, but
      // for the few any-school spells.
      const lim = sktSchoolLimit(v, R);
      let offLeft = lim ? lim.free - lim.off : Infinity;
      const ok = n => { if (!lim || !lim.outside(n)) return true; if (offLeft > 0){ offLeft--; return true; } return false; };
      { const extra = (lst.spells || []).length - sktPickedSpells(v, R, lst.spells).length;
        if (want && (lst.spells || []).length - extra < want) lst.spells = (lst.spells || []).concat(src.filter(n => !(lst.spells || []).includes(n) && ok(n))).slice(0, want + extra); }
    });
    // Another class's subclass and skill.
    sktClassLevels(b, R).slice(1).forEach(p => {
      const c2 = sktRulesClass(R, p.cls), m = p.entry;
      if (p.level >= c2.subclassLevel && !m.subclass){ const s2 = c2.subclasses.find(x => x.core) || c2.subclasses[0]; if (s2) m.subclass = s2.shortName; }
      { const pk = sktSubclassSpellPick(sktRulesSubclass(c2, m.subclass)); if (pk && !pk.options.some(o => o.value === m.subclassPick)) m.subclassPick = pk.options[0].value; }
      const sk = _sktSkillChoice(((c2.multiclassing || {}).proficienciesGained || {}).skills);
      if (sk.count && (m.skills || []).length < sk.count) m.skills = bySkill(sk.from.filter(k => !Object.keys(rec.sheet.skillProf || {}).includes(k))).slice(0, sk.count);
    });
    // Spells from feats and the species; a feat's own picks.
    sktFeatSpells(b, R).concat([sktSpeciesSpellGrant(R, b)].filter(Boolean)).forEach(g => {
      const key = g.feat === '@species' ? null : g.feat;
      const ch = key ? (b.featChoices[key] = Object.assign({}, b.featChoices[key])) : (b.speciesChoice = Object.assign({}, b.speciesChoice));
      if (!g.block && g.blocks.length) ch.spellList = g.blocks[0].name;
      if (g.abilityChoices && !g.ability) ch.spellAbility = order.find(k => g.abilityChoices.includes(k)) || g.abilityChoices[0];
      // Spells the character doesn't have yet first — not another grant's either (a Savant's
      // free spells add to the book) — the common picks before the rest.
      const known = new Set([].concat(b.cantrips || [], b.spells || [], b.spellbook || [], ...Object.values(b.featChoices || {}).map(x => (x && x.spells) || []), (b.speciesChoice || {}).spells || []));
      g.choices.forEach(c => { if (c.picked.length < c.count){ const cantrip = c.options.every(n => ((sktRulesSpell(R, n) || {}).level || 0) === 0);
        const free = (cantrip ? cbCantripPref(R, c.options) : cbBySpellPref(R, c.options)).filter(n => !(ch.spells || []).includes(n));
        ch.spells = (ch.spells || []).concat(free.filter(n => !known.has(n)).concat(free.filter(n => known.has(n))).slice(0, c.count - c.picked.length)); } });
    });
    sktBuildFeatNames(b, R).forEach(n => {
      const fc = sktFeatChoices(R, b, n, rec), f = sktRulesFeat(R, n); if (!f) return;
      const ch = b.featChoices[n] = Object.assign({}, b.featChoices[n]);
      const held = new Set(Object.keys(sktComputeCharacter(b, R).sheet.skillProf || {}));
      const fresh = list => bySkill(list).sort((x, y) => held.has(x) - held.has(y));
      fc.choices.forEach(c => {
        if (c.kind === 'skillsTools'){ if ((ch.skills || []).length + (ch.tools || []).length < c.count) ch.skills = fresh(c.options.filter(o => o.startsWith('s:')).map(o => o.slice(2))).slice(0, c.count); }
        else if ((ch[c.kind] || []).length < c.count) ch[c.kind] = (c.kind === 'skills' ? fresh(c.options) : c.options).slice(0, c.count);
      });
      const ac2 = cbFeatAbilityChoice(f);
      // Resilient gives the save proficiency in the ability it raises: a
      // fighter's Strength (a save it already has) wasted it. One it lacks first.
      const owned = ac2 && ac2.savesToo ? cbSavesWithout(b, R, n) : new Set();
      if (ac2 && !Object.keys(ch.inc || {}).length){ const k = order.find(x => ac2.from.includes(x) && !owned.has(x)) || order.find(x => ac2.from.includes(x)); if (k) ch.inc = { [k]: ac2.amount }; }
    });
    if (R.edition === '2024' && sp.additionalSpells && sp.additionalSpells.length > 1 && !b.speciesChoice.lineage) b.speciesChoice.lineage = sp.additionalSpells[0].name;
  }
}

CB_RENDER.abilities = () => {
  const b = CB.build, R = CB.R;
  const m = b.abilities.method || 'array';
  const base = b.abilities.base;
  const final = sktBuildAbilities(b, R);
  const why = sktAbilityBreakdown(b, R);
  const seg = [['array', 'Standard array'], ['pointbuy', 'Point buy'], ['roll', 'Roll'], ['manual', 'Enter scores']]
    .map(([k, l]) => '<button class="' + (m === k ? 'on' : '') + '" data-cb-method="' + k + '">' + l + '</button>').join('');
  let pool = null, note = '';
  if (m === 'array') pool = SKT_STANDARD_ARRAY;
  if (m === 'roll') pool = b.abilities.rolled || null;
  if (m === 'pointbuy'){
    const spent = SKT_ABS.reduce((s, k) => s + (SKT_POINT_BUY[base[k]] ?? 99), 0);
    note = '<div class="cb-counter' + (spent <= 27 ? ' ok' : '') + '">' + (27 - spent) + ' of 27 points left</div>';
  }
  if (m === 'roll') note = '<button class="btn" data-cb="roll">🎲 Roll 4d6, drop the lowest — six times</button>'
    + (pool ? '<div class="cb-dim">Rolled: ' + pool.join(', ') + '. Assign each to an ability.</div>' : '');
  const rows = SKT_ABS.map(k => {
    let ctrl;
    if (m === 'manual') ctrl = '<input type="number" min="3" max="20" data-cb-score="' + k + '" value="' + base[k] + '">';
    else if (m === 'pointbuy') ctrl = '<button class="btn small" data-cb-pb="' + k + ':-1"' + (base[k] <= 8 ? ' disabled' : '') + '>−</button><b class="cb-pbv">' + base[k] + '</b><button class="btn small" data-cb-pb="' + k + ':1"' + (base[k] >= 15 ? ' disabled' : '') + '>+</button>';
    else ctrl = pool ? '<select class="cb-sel" data-cb-assign="' + k + '">' + pool.map((v, i) => '<option value="' + i + '"' + ((b.abilities.assign || {})[k] === i ? ' selected' : '') + '>' + v + '</option>').join('') + '</select>' : '<span class="cb-dim">roll first</span>';
    const bonus = final[k] - base[k];
    return '<div class="cb-abrow"><span class="cb-abn">' + cbAbLabel(k) + '</span><span class="cb-abc">' + ctrl + '</span>'
      + '<span class="cb-abb" title="' + cbEsc(why[k] || '') + '">' + (bonus ? sktSigned(bonus) : '') + '</span><b class="cb-abf" title="' + cbEsc(why[k] || '') + '">' + final[k] + '</b><i class="cb-abm">' + sktSigned(sktMod(final[k])) + '</i></div>';
  }).join('');
  const where = R.edition === '2024' ? 'Background and feat increases are included.' : 'Species and feat increases are included.';
  return '<h3>Ability scores</h3><div class="cb-seg">' + seg + '</div>'
    + (b.cls && (m === 'array' || m === 'pointbuy') ? '<button class="btn small cb-suggest-btn" data-cb="suggest">Suggest for a ' + cbEsc(b.cls) + '</button>' : '') + note
    + '<div class="cb-abtable"><div class="cb-abrow cb-abhead"><span></span><span>Base</span><span>Bonus</span><span>Score</span><span>Mod</span></div>' + rows + '</div>'
    + '<div class="cb-dim">' + where + '</div>'
    + '<div class="cb-whylist">' + SKT_ABS.filter(k => (why[k] || '').includes('·')).map(k => '<div><b>' + cbAbLabel(k) + '</b> ' + cbEsc(why[k]) + '</div>').join('') + '</div>';
};

CB_RENDER.skills = () => {
  const b = CB.build, R = CB.R;
  const cls = sktRulesClass(R, b.cls);
  if (!cls) return '<h3>Skills</h3><div class="cb-dim">Choose a class first.</div>';
  const rec = CB.rec;
  // What other choices already grant, shown ticked and fixed.
  const granted = cbGrantedSkills();
  const dups = cbDupSkills();
  let html = '<h3>Skills</h3>';
  if (dups.length){
    const have = new Set(Object.keys((rec.sheet || {}).skillProf || {}));
    html += '<h4>In place of ' + cbEsc(dups.map(k => SKT_SKILL_LABEL[k]).join(', ')) + '</h4><div class="cb-dim">Two of your sources both give ' + cbEsc(dups.map(k => SKT_SKILL_LABEL[k]).join(', '))
      + ', so choose ' + (dups.length === 1 ? 'another skill' : dups.length + ' other skills') + ' instead.</div>' + cbCounter((b.replSkills || []).length, dups.length, 'chosen')
      + cbChecks(Object.keys(SKT_SKILLS).filter(k => !have.has(k) || (b.replSkills || []).includes(k)).map(k => ({ value: k, label: SKT_SKILL_LABEL[k] })), b.replSkills || [], dups.length, 'cb-replskill');
  }
  html += '<h4>' + cbEsc(cls.name) + ' skills</h4>' + cbCounter((b.skills || []).length, cls.skillChoice.count, 'chosen')
    + cbChecks(cls.skillChoice.from.map(k => ({ value: k, label: SKT_SKILL_LABEL[k] })), b.skills || [], cls.skillChoice.count, 'cb-skill', granted);
  const ex = cbExpertiseCount();
  if (ex){
    let profd = Object.keys(rec.sheet.skillProf || {});
    // A 2024 wizard's only expertise is Scholar, and Scholar names its six
    // skills: Insight or Perception was on offer because the wizard had it.
    const scholar = R.edition === '2024' && cls.key === 'wizard';
    if (scholar) profd = profd.filter(k => ['arcana', 'history', 'investigation', 'medicine', 'nature', 'religion'].includes(k));
    // A 2014 rogue: "two of your skill proficiencies, or one of your skill
    // proficiencies and your proficiency with thieves' tools".
    const tt = R.edition === '2014' && cls.key === 'rogue' && ((rec.sheet.proficiencies || {}).tools || []).some(t => /^thieves' tools/i.test(t));
    html += '<h4>' + (scholar ? 'Scholar' : 'Expertise') + '</h4><div class="cb-dim">' + (scholar
      ? 'Expertise in one of these you are proficient in: Arcana, History, Investigation, Medicine, Nature or Religion.'
      : 'Double your proficiency bonus in ' + ex + ' skill' + (ex === 1 ? '' : 's') + ' you are proficient in.') + '</div>'
      + cbCounter((b.expertise || []).length, ex, 'chosen')
      + cbChecks(profd.map(k => ({ value: k, label: SKT_SKILL_LABEL[k] })).concat(tt ? [{ value: "thieves' tools", label: "Thieves' Tools" }] : []), b.expertise || [], ex, 'cb-expert');
  }
  const langCount = cbLanguageCount();
  if (langCount){
    const known = (rec.sheet.languages || '').split(', ').filter(Boolean).filter(l => !(b.languages || []).includes(l));
    html += '<h4>Languages</h4><div class="cb-dim">Already known: ' + cbEsc(known.join(', ') || '—') + '. Choose ' + langCount + ' more.</div>'
      + (() => {
        const all = [...new Set(sktLanguageOptions(R, b).concat(b.languages || []))].filter(n => !known.includes(n));
        const L = n => (R.languages || []).find(l => l.name === n) || {};
        const std = all.filter(n => L(n).core !== false && L(n).type === 'standard'), rare = all.filter(n => L(n).core !== false && L(n).type !== 'standard'), other = all.filter(n => L(n).core === false);
        const pick = (list, label, fold) => !list.length ? '' : fold
          ? '<details class="cb-more"' + (list.some(n => (b.languages || []).includes(n)) ? ' open' : '') + '><summary>' + label + ' <i>' + list.length + '</i></summary>' + cbChecks(list, b.languages || [], langCount, 'cb-lang') + '</details>'
          : '<h5 class="cb-sub-h">' + label + '</h5>' + cbChecks(list, b.languages || [], langCount, 'cb-lang');
        return pick(std, 'Standard', false) + pick(rare, 'Rare', false) + pick(other, 'From other books', true);
      })();
  }
  // Skills and weapons a subclass feature lets the player choose.
  sktProfChoices(b, R).forEach(c => {
    const label = k => c.kind === 'skills' ? SKT_SKILL_LABEL[k] : c.kind === 'weapons' ? _sktTitle(k) : k;
    // Skills the character already has from elsewhere can't be picked again.
    const locked = {};
    if (c.kind === 'skills') c.options.forEach(k => { if ((rec.sheet.skillProf || {})[k] && !c.picked.includes(k)) locked[c.feature + '||skills||' + k] = 'already'; });
    html += '<h4>' + ({ skills: 'Skills', weapons: 'Weapons', enemies: 'Favored enemies', terrains: 'Favored terrains', enhancements: 'Animal enhancements' }[c.kind]) + ' — ' + cbEsc(c.feature) + '</h4>' + cbCounter(c.picked.length, c.count, 'chosen')
      + cbChecks(c.options.map(k => ({ value: c.feature + '||' + c.kind + '||' + k, label: label(k) })), c.picked.map(k => c.feature + '||' + c.kind + '||' + k), c.count, 'cb-profpick', locked);
  });
  // Tools the class, background or species leaves to the player.
  sktToolChoices(b, R).forEach(c => {
    const picks = (b.toolPicks || {})[c.key] || [];
    html += '<h4>Tools — ' + cbEsc(c.label) + '</h4>' + cbCounter(picks.length, c.count, 'chosen')
      + cbChecks(c.options.map(t => ({ value: c.key + '||' + t, label: t })), picks.map(t => c.key + '||' + t), c.count, 'cb-tool');
  });
  html += '<h4>All skills</h4><div class="cb-skilltable">' + Object.keys(SKT_SKILLS).map(k =>
    '<div class="cb-sk' + (rec.sheet.skillProf[k] ? ' prof' + rec.sheet.skillProf[k] : '') + '"><span>' + SKT_SKILL_LABEL[k] + ' <i>' + SKT_SKILLS[k].toUpperCase() + '</i></span><b>' + sktSigned(rec.sheet.skills[k]) + '</b></div>').join('') + '</div>';
  return html;
};
// Skills two fixed sources both give (a half-orc's Menacing and a background's
// Intimidation): the rule is a different skill instead, which the builder
// never offered, so that character came out a skill short.
function cbDupSkills(){
  const b = CB.build, R = CB.R, seen = {};
  const sp = sktRulesSpecies(R, b.species), sub = sp && sktSpeciesSub(sp, b), bg = sktBuildBackground(R, b);
  const from = (list, label) => (list || []).forEach(o => Object.keys(o).forEach(k => { const sk = sktSkillKey(k); if (sk && o[k] === true) (seen[sk] = seen[sk] || new Set()).add(label); }));
  from(bg && bg.skills, 'background'); from(sp && sp.skills, 'species'); from(sub && sub.skills, 'species');
  const trait = n => sp && (sp.entries || []).some(e => e && e.name === n);
  if (R.edition === '2014' && trait('Keen Senses')) (seen.perception = seen.perception || new Set()).add('species trait');
  if (trait('Menacing')) (seen.intimidation = seen.intimidation || new Set()).add('species trait');
  return Object.keys(seen).filter(k => seen[k].size > 1);
}
// Skills a background or species gives outright: skill → where from.
function cbGrantedSkills(){
  const b = CB.build, R = CB.R, granted = {};
  const sp = sktRulesSpecies(R, b.species), bg = sktBuildBackground(R, b);
  const grant = (list, label) => (list || []).forEach(o => Object.keys(o).forEach(k => { const sk = sktSkillKey(k); if (sk && o[k] === true) granted[sk] = label; }));
  grant(bg && bg.skills, 'background'); grant(sp && sp.skills, 'species');
  (b.speciesSkills || []).forEach(k => { granted[k] = 'species'; });
  if (R.edition === '2014' && sp && sp.entries && sp.entries.some(e => e && e.name === 'Keen Senses')) granted.perception = 'species';
  if (sp && sp.entries && sp.entries.some(e => e && e.name === 'Menacing')) granted.intimidation = 'species';
  (b.replSkills || []).forEach(k => { granted[k] = 'replacement'; });
  return granted;
}

// What breaks the rules, beside what is still to choose: too many picks, a
// pick that no longer fits (a level lowered, a background changed, a score
// dropped) and a prerequisite no longer met. The pickers stop these as they
// are made; this catches what a later change leaves behind, which nothing
// did: a 9th-level warlock taken back to 3rd kept all five invocations,
// Ascendant Step among them, and the sheet went on applying them. Saving is
// still allowed (a DM's exception is theirs to make), but never unnamed.
function cbRuleBreaks(){
  const b = CB.build, R = CB.R, out = [];
  // The sheet as the build stands now: CB.rec is the last render's, and a
  // quick build or a save can run before the next one.
  const key = JSON.stringify(b);
  if (!CB._rbRec || CB._rbKey !== key){ CB._rbKey = key; CB._rbRec = sktComputeCharacter(b, R); }
  const rec = CB._rbRec;
  const cls = sktRulesClass(R, b.cls);
  if (!cls || !rec) return out;
  const add = (step, what) => out.push({ step, what, rule: true });
  const SK = k => SKT_SKILL_LABEL[k] || k, list = a => a.join(', ');
  const over = (have, max, step, what) => { if (have > max) add(step, (have - max) + ' ' + String(what).replace(/\(s\)/g, have - max === 1 ? '' : 's') + ' too many (' + max + ' allowed)'); };
  // Skills.
  const skills = b.skills || [];
  over(skills.length, cls.skillChoice.count, 'skills', cls.name + ' skill' + (skills.length - cls.skillChoice.count === 1 ? '' : 's'));
  { const off = skills.filter(k => !cls.skillChoice.from.includes(k)); if (off.length) add('skills', list(off.map(SK)) + ' isn’t a ' + cls.name + ' skill'); }
  { const g = cbGrantedSkills(), dup = skills.filter(k => g[k]); if (dup.length) add('skills', list(dup.map(SK)) + ' also comes from your ' + g[dup[0]] + ' — choose another ' + cls.name + ' skill'); }
  { const sp = sktRulesSpecies(R, b.species), sc = sp && cbSpeciesSkillChoice(sp, sktSpeciesSub(sp, b)); over((b.speciesSkills || []).length, sc ? sc.count : 0, 'species', 'species skill(s)'); }
  // Expertise: how many, and only in skills the character is proficient in.
  { const ex = cbExpertiseCount(), exp = b.expertise || [], prof = rec.sheet.skillProf || {};
    over(exp.length, ex, 'skills', 'expertise');
    const tools = ((rec.sheet.proficiencies || {}).tools || []).map(t => String(t).toLowerCase().replace(/ \(expertise\)$/, ''));
    const np = exp.filter(k => !prof[k] && !tools.includes(k)); if (np.length) add('skills', 'expertise in ' + list(np.map(SK)) + ' without proficiency');
    if (R.edition === '2024' && cls.key === 'wizard'){ const bad = exp.filter(k => !['arcana', 'history', 'investigation', 'medicine', 'nature', 'religion'].includes(k)); if (bad.length) add('skills', 'Scholar can’t be ' + list(bad.map(SK))); } }
  over((b.languages || []).length, cbLanguageCount(), 'skills', 'language(s)');
  over((b.replSkills || []).length, cbDupSkills().length, 'skills', 'replacement skill(s)');
  over((b.masteries || []).length, cbMasteryCount(), 'levels', 'weapon master' + ((b.masteries || []).length - cbMasteryCount() === 1 ? 'y' : 'ies'));
  sktToolChoices(b, R).forEach(c => over(((b.toolPicks || {})[c.key] || []).length, c.count, 'skills', 'tool(s) for ' + c.label));
  sktProfChoices(b, R).forEach(c => over(c.picked.length, c.count, 'skills', c.kind + ' from ' + c.feature));
  // Invocations, maneuvers, metamagic, fighting styles, infusions.
  { const ch = {}; sktOptionalChoices(b, R).forEach(o => { ch[o.name] = o; });
    Object.keys(b.optional || {}).forEach(name => {
      const have = b.optional[name] || []; if (!have.length) return;
      const o = ch[name];
      over(have.length, o ? o.count : 0, 'levels', name);
      if (o && o.kind === 'feat') return;
      have.forEach(n => { const x = R.optional.find(y => y.name === n); const q = x && sktOptionalPrereq(R, b, x); if (q && !q.ok) add('levels', n + ' needs ' + q.text); });
    }); }
  // A 2024 Resilient raises an ability "in which you lack saving throw
  // proficiency": not one the class already gives.
  sktBuildFeatEntries(b, R).forEach(e => {
    const f = sktRulesFeat(R, e.key), ch = f && cbFeatAbilityChoice(f), k = ch && ch.lacksSave && Object.keys((b.featChoices[e.key] || {}).inc || {})[0];
    if (k && cbSavesWithout(b, R, e.key).has(k)) add('levels', e.key + ': ' + cbAbLabel(k) + ' saves are already proficient; choose an ability without them');
  });
  // Feats: no non-repeatable feat twice, and each one's prerequisite.
  { const names = sktBuildFeatNames(b, R), seen = {};
    names.forEach(n => { const f = sktRulesFeat(R, n); if (seen[n] && !(f && f.repeatable)) add('levels', n + ' is taken twice'); seen[n] = true; });
    Object.keys(b.asi || {}).forEach(k => {
      const pk = b.asi[k]; if (!pk || pk.type !== 'feat' || !pk.feat) return;
      const f = sktRulesFeat(R, pk.feat), q = f && sktFeatPrereq(R, b, f, rec); if (q && !q.ok) add('levels', pk.feat + ' needs ' + q.text);
    });
    if (b.originFeat){ const f = sktRulesFeat(R, b.originFeat), q = f && sktFeatPrereq(R, Object.assign({}, b, { level: 1 }), f, rec); if (q && !q.ok) add('species', b.originFeat + ' needs ' + q.text);
      const sp = sktRulesSpecies(R, b.species); if (sp && !cbSpeciesFeatSlot(R, sp, sktSpeciesSub(sp, b))) add('species', b.originFeat + ' is left from an earlier species; a ' + b.species + ' has no origin feat'); } }
  // Ability increases on abilities they can't go to.
  { const sum = o => Object.values(o || {}).reduce((n, v) => n + (+v || 0), 0);
    if (R.edition === '2014'){
      const sp = sktRulesSpecies(R, b.species), ac = sktSpeciesAsiChoice(sp, sp && sktSpeciesSub(sp, b), b), got = b.speciesAsi || {}, ks = Object.keys(got).filter(k => +got[k]);
      if (ks.length && !ac) add('species', 'species ability increases this species doesn’t give');
      else if (ac && ac.flex){ if (sum(got) > 3 || ks.some(k => +got[k] > 2)) add('species', 'species increases add up to more than +2 / +1'); }
      else if (ac){ const bad = ks.filter(k => !(ac.from || []).includes(k)); if (bad.length) add('species', 'a species increase on ' + list(bad.map(cbAbLabel))); if (ks.length > ac.count) add('species', (ks.length - ac.count) + ' species increase(s) too many'); }
    } else {
      const bg = sktBuildBackground(R, b), a0 = bg && Array.isArray(bg.ability) && (bg.ability[0] || {}).choose;
      const from = a0 && a0.weighted ? a0.weighted.from : SKT_ABS, got = b.bgAsi || {}, ks = Object.keys(got).filter(k => +got[k]);
      const bad = ks.filter(k => !from.includes(k)); if (bad.length) add('background', 'a background increase on ' + list(bad.map(cbAbLabel)) + ' (' + (bg ? bg.name : 'this background') + ': ' + list(from.map(cbAbLabel)) + ')');
      if (sum(got) > 3 || ks.some(k => +got[k] > 2)) add('background', 'background increases add up to more than +2 / +1');
    }
    Object.keys(b.asi || {}).forEach(k => { const pk = b.asi[k]; if (pk && pk.type === 'asi' && sum(pk.inc) > 2) add('levels', 'level ' + k + ' raises scores by more than 2'); }); }
  // Armour worn without the training for it: allowed, but it costs
  // disadvantage on every Strength and Dexterity roll and all spellcasting,
  // which the sheet doesn't apply — a wizard in plate showed AC 18 and
  // nothing else.
  { const gear = sktBuildEquipment(b, R), pa = ((rec.sheet.proficiencies || {}).armor || []).map(x => String(x).toLowerCase());
    const kind = gear.armor && { LA: 'light', MA: 'medium', HA: 'heavy' }[String(gear.armor.type || '').split('|')[0]];
    if (kind && !pa.includes(kind)) add('equipment', (gear.armor._name || _sktTitle(gear.armor.name)) + ' without ' + kind + ' armor training: disadvantage on Strength and Dexterity rolls, and no spellcasting');
    if (gear.shield && !pa.includes('shield')) add('equipment', 'a shield without shield training: disadvantage on Strength and Dexterity rolls, and no spellcasting'); }
  // Spells off the class's list: a patron or domain changed, a feat or
  // species that widened the list gone. The counts are sktBuildTodo's.
  { const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R)), own = new Set((b.customSpells || []).map(c => c.name));
    if (sc) (sc.classes || [{ primary: true, sc, view: b, entry: null, cls: b.cls }]).forEach(x => {
      const v = x.view || b, lst = x.primary ? b : (x.entry || {});
      const can0 = new Set(sktSpellOptions(R, v, 0).map(o => o.name)), can = new Set(sktBuildAlwaysPrepared(v, R));
      for (let lv = 1; lv <= 9; lv++) sktSpellOptions(R, v, lv).forEach(o => can.add(o.name));
      const off = (lst.cantrips || []).filter(n => !can0.has(n) && !own.has(n))
        .concat([].concat(lst.spells || [], lst.spellbook || []).filter((n, i, a) => a.indexOf(n) === i && !can.has(n) && !own.has(n)));
      if (off.length) add('spells', list(off) + (off.length === 1 ? ' isn’t' : ' aren’t') + ' on the ' + _sktTitle(x.cls || b.cls) + ' spell list');
      // A wizard prepares from the book.
      if (x.sc.spellbook && (lst.spellbook || []).length){ const nb = (lst.spells || []).filter(n => !lst.spellbook.includes(n) && !own.has(n)); if (nb.length) add('spells', list(nb) + ' prepared but not in the spellbook'); }
    });
    if (sc) (sc.classes || [{ view: b, cls: b.cls }]).forEach(x => {
      const lim = sktSchoolLimit(x.view || b, R);
      if (lim && lim.off > lim.free) add('spells', (sc.classes ? _sktTitle(x.cls) + ': ' : '') + _sktCountOf(lim.off - lim.free, 'spell') + ' not ' + lim.text + ' too many (' + lim.free + ' from any school allowed)');
    }); }
  // Multiclassing: each class's prerequisite, the first one's included.
  { const parts = sktClassLevels(b, R);
    if (parts.length > 1){ const ab = sktBuildAbilities(b, R), need = [...new Set(parts.map(q => q.cls).filter(n => !sktMulticlassOk(R, n, ab)))];
      if (need.length) add('class', 'multiclassing needs ' + need.map(n => sktMulticlassNeedText(R, n) + ' (' + _sktTitle(n) + ')').join('; ')); } }
  return out;
}
// The picks the builder counts itself (the rules engine's list doesn't know
// them): a rogue reaching 6th level gained two expertise and nothing asked.
function cbStillToChoose(){
  const b = CB.build, R = CB.R, out = [];
  if (!sktRulesClass(R, b.cls)) return out;
  const short = (have, want, step, what) => { if (have < want) out.push({ step, what: (want - have) + ' ' + what }); };
  short((b.expertise || []).length, cbExpertiseCount(), 'skills', 'expertise');
  sktBuildFeatEntries(b, R).forEach(e => {
    const f = sktRulesFeat(R, e.key), ac = f && !/^Ability Score Improvement$/i.test(f.name) && cbFeatAbilityChoice(f);
    if (ac && !Object.keys((b.featChoices[e.key] || {}).inc || {}).length)
      out.push({ step: e.src === 'origin' ? 'species' : e.src === 'bg' ? 'background' : 'levels', what: 'the ability increase from ' + e.key });
  });
  short((b.replSkills || []).length, cbDupSkills().length, 'skills', 'skill in place of one you have twice');
  short((b.languages || []).length, cbLanguageCount(), 'skills', 'language' + (cbLanguageCount() - (b.languages || []).length === 1 ? '' : 's'));
  short((b.masteries || []).length, cbMasteryCount(), 'levels', 'weapon master' + (cbMasteryCount() - (b.masteries || []).length === 1 ? 'y' : 'ies'));
  { const sp = sktRulesSpecies(R, b.species), sc = sp && cbSpeciesSkillChoice(sp, sktSpeciesSub(sp, b)); if (sc) short((b.speciesSkills || []).length, sc.count, 'species', 'species skill' + (sc.count - (b.speciesSkills || []).length === 1 ? '' : 's')); }
  return out;
}
// Everything left: what is still to choose, then what breaks the rules.
function cbTodo(){ return CB && CB.R ? sktBuildTodo(CB.build, CB.R).concat(cbStillToChoose(), cbRuleBreaks()) : []; }
// What a saved character still has to choose, for their sheet (Kael's second
// weapon mastery, Zindle's species skills: invisible unless someone opened
// the builder). The builder's own checks, run on a borrowed copy while the
// builder is shut, remembered per build so a sheet redraw costs nothing.
const _cbTodoMemo = new Map();
function cbTodoFor(build, R, prior){
  if (!build || !R || CB) return null;
  const key = R.edition + '|' + JSON.stringify(build);
  if (_cbTodoMemo.has(key)) return _cbTodoMemo.get(key);
  let out = null;
  try {
    const b = JSON.parse(JSON.stringify(build));
    CB = { build: b, R, mode: 'edit', idx: null, step: 'review', multi0: JSON.parse(JSON.stringify(b.multi || [])), fromLevel: b.level };
    CB.rec = sktComputeCharacter(b, R, prior || null);
    out = cbTodo().filter(t => t && t.step !== 'basics').map(t => ({ step: t.step, what: t.what || t.text, rule: !!t.rule }));
  } catch(e){ out = null; }
  finally { CB = null; }
  if (_cbTodoMemo.size > 40) _cbTodoMemo.clear();
  _cbTodoMemo.set(key, out);
  return out;
}

function cbExpertiseCount(){
  const cls = sktRulesClass(CB.R, CB.build.cls); if (!cls) return 0;
  const L = CB.build.level || 1;
  let n = cls.features.filter(f => f.level <= L && /^Expertise$/i.test(f.name)).length * 2;
  if (CB.R.edition === '2024' && cls.key === 'ranger' && L >= 2) n += 1;         // Deft Explorer
  if (CB.R.edition === '2024' && cls.key === 'wizard' && L >= 2) n += 1;         // Scholar
  return n;
}
// Languages a subclass feature lets the player learn (Knowledge Domain, Mastermind).
function cbSubclassLanguages(){
  return sktRulesClass(CB.R, CB.build.cls) ? sktSubclassProfFeatures(CB.build, CB.R).reduce((n, x) => n + x.g.choices.filter(c => c.kind === 'languages').reduce((m, c) => m + c.count, 0), 0) : 0;
}
// Languages class features add: the 2024 rogue's one beside Thieves' Cant,
// the 2024 ranger's two from Deft Explorer, a 2014 ranger's one per
// favored enemy (1st, 6th and 14th level).
function cbClassLanguages(){
  const R = CB.R;
  return sktClassLevels(CB.build, R).reduce((n, p) => {
    if (p.key === 'rogue' && R.edition === '2024') n += 1;
    if (p.key === 'ranger' && R.edition === '2024' && p.level >= 2) n += 2;
    if (p.key === 'ranger' && R.edition === '2014') n += [1, 6, 14].filter(l => p.level >= l).length;
    return n;
  }, 0);
}
function cbLanguageCount(){
  const R = CB.R, b = CB.build;
  if (R.edition === '2024') return 2 + cbSubclassLanguages() + cbClassLanguages();
  let n = 0;
  const sp = sktRulesSpecies(R, b.species), sub = sp && sktSpeciesSub(sp, b);
  const bg = sktBuildBackground(R, b);
  [sp && sp.languages, sub && sub.languages, bg && bg.languages].forEach(list => (list || []).forEach(o => {
    n += (+o.anyStandard || 0) + (+o.any || 0) + (o.choose ? (o.choose.count || 1) : 0);
  }));
  return n + cbSubclassLanguages() + cbClassLanguages();
}
// The weapons whose mastery the character can take: ones it is proficient
// with. Weapons, not the focuses shaped like one: the arcane Staff and the
// druid's Wooden Staff are a quarterstaff, and were listed again beside it.
function cbMasteryOptions(rec){
  const R = CB.R, P = rec.sheet.proficiencies;
  const prof = P.weapons, rules = P.weaponRules || [];
  const can = i => prof.includes(i.weaponCategory) || prof.includes(i.name.toLowerCase())
    || rules.some(r => r.cat === i.weaponCategory && r.props.some(p => (i.property || []).map(x => String(x).split('|')[0]).includes(p)));
  return Object.values(R.items).filter(i => i.mastery && i.weaponCategory && can(i) && !/^SCF/.test(String(i.type || '')))
    .map(i => i.name).filter((n, k, a) => a.indexOf(n) === k).sort();
}
function cbMasteryCount(){
  if (!CB || !CB.R || CB.R.edition !== '2024') return 0;
  const cls = sktRulesClass(CB.R, CB.build.cls);
  if (!cls) return 0;
  const L = CB.build.level || 1;
  // Fighters and barbarians have a column for it; paladins, rangers and
  // rogues only say "two kinds" in the feature's text.
  const n = sktClassColumn(cls, 'Weapon Mastery', L);
  if (typeof n === 'number') return n;
  return cls.features.some(f => f.name === 'Weapon Mastery' && f.level <= L) ? 2 : 0;
}

CB_RENDER.levels = () => {
  const b = CB.build, R = CB.R;
  const cls = sktRulesClass(R, b.cls);
  if (!cls) return '<h3>Levels</h3><div class="cb-dim">Choose a class first.</div>';
  const L = b.level || 1;
  let html = '<h3>Levels</h3>';
  if (CB.mode === 'levelup' && CB.fromLevel && (CB.multi0 || []).length){
    html += '<h4>This level goes to</h4><div class="cb-seg"><button class="' + (CB.lvlTo === 'first' ? 'on' : '') + '" data-cb-lvlto="first">' + cbEsc(cls.name) + '</button>'
      + CB.multi0.map((m, i) => '<button class="' + (CB.lvlTo === String(i) ? 'on' : '') + '" data-cb-lvlto="' + i + '">' + cbEsc(_sktTitle(m.cls)) + '</button>').join('')
      + '</div><div class="cb-dim">Another class entirely is added on the Class step.</div>';
  }
  if (CB.mode === 'levelup' && CB.fromLevel){
    const was = {}; sktClassLevels(Object.assign({}, b, { level: CB.fromLevel, multi: CB.multi0 || [] }), R).forEach(p => { was[p.key] = p.level; });
    const fresh = sktBuildFeatures(b, R).filter(f => !f.info && f.cls && f.level > (was[f.cls] || 0));
    html += '<div class="cb-new"><b>New at level ' + L + '</b>' + (fresh.length ? fresh.map(f => '<div class="cb-feat"><b>' + cbEsc(f.name) + '</b> ' + (f.mech ? '<span class="cb-badge">applied</span>' : '') + cbFeatureText(f.text, true) + '</div>').join('') : '<div class="cb-dim">No new features — just hit points and anything below.</div>') + '</div>';
  }
  // Hit points.
  if (L > 1){
    const avg = Math.floor(cls.hd / 2) + 1;
    const hm = (b.hp && b.hp.method) || 'average';
    html += '<h4>Hit points</h4><div class="cb-seg"><button class="' + (hm === 'average' ? 'on' : '') + '" data-cb-hp="average">Take the average (' + avg + ')</button>'
      + '<button class="' + (hm === 'rolled' ? 'on' : '') + '" data-cb-hp="rolled">Roll</button>'
      + '<button class="' + (hm === 'manual' ? 'on' : '') + '" data-cb-hp="manual">Enter it</button></div>';
    if (hm === 'manual' && CB.hpUp){
      const hd = cbLevelHd(), u = CB.hpUp;
      html += '<div class="cb-hpup"><span>Level ' + L + ' adds</span><div class="cb-seg"><button class="' + (u.how === 'average' ? 'on' : '') + '" data-cb-hpup="average">Average +' + cbHpUpGain('average') + '</button>'
        + '<button class="' + (u.how === 'rolled' ? 'on' : '') + '" data-cb-hpup="rolled">Roll d' + hd + '</button></div>'
        // Rolled at the table: the die is a box to type into; 🎲 rolls it here instead.
        + (u.how === 'rolled' ? '<label class="cb-hproll">The d' + hd + ' rolled <input type="number" min="1" max="' + hd + '" data-cb-hpupdie value="' + (u.roll || '') + '" aria-label="What the d' + hd + ' rolled">'
          + '<button class="btn small" data-cb-hpup="rolled" title="Roll it here">🎲</button></label><span class="cb-dim">Rolled real dice? Type what came up.</span>' : '')
        + '<span class="cb-dim">' + u.base + ' → ' + b.hp.manual + '' + (cbHpUpExtra(Math.max(1, Math.floor(hd / 2) + 1 + (Math.floor(((sktBuildAbilities(b, R) || {}).con - 10) / 2) || 0))) ? ' (the die, your Constitution modifier, and what else adds hit points: Tough and the like)' : ' (the die, plus your Constitution modifier)') + '</span></div>';
    }
    if (hm === 'manual') html += '<label class="cb-f">Hit point maximum<input type="number" min="1" data-cb-hpmanual value="' + (b.hp.manual || CB.rec.hpMax) + '"></label>';
    if (hm === 'rolled'){
      let rows = '';
      const parts = sktClassLevels(b, R), multi = parts.length > 1;
      const row = (key, label, hd) => { const v = (b.hp.rolls || {})[key] || '';
        return '<label class="cb-hproll">' + cbEsc(label) + ' <input type="number" min="1" max="' + hd + '" data-cb-hproll="' + cbEsc(key) + '" value="' + v + '"><button class="btn small" data-cb-hpdice="' + cbEsc(key) + '">🎲 d' + hd + '</button></label>'; };
      for (let lv = 2; lv <= parts[0].level; lv++) rows += row(String(lv), (multi ? _sktTitle(parts[0].cls) + ' ' : 'Level ') + lv, cls.hd);
      // Each other class's levels, its own die from its first level on.
      parts.slice(1).forEach(p => { const h2 = (sktRulesClass(R, p.cls) || {}).hd || 8;
        for (let i = 1; i <= p.level; i++) rows += row(p.key + '@' + i, _sktTitle(p.cls) + ' ' + i, h2); });
      html += '<div class="cb-hprolls">' + rows + '</div>';
    }
    html += '<div class="cb-dim">Level 1 is always the full d' + cls.hd + '. Your Constitution modifier is added every level.'
      + (sktIsMulticlass(b, R) && hm !== 'rolled' ? ' Levels in other classes take their average.' : '') + '</div>';
  }
  // Features that are a choice: Divine Order, Primal Order, Blessed Strikes…
  sktBuildChoices(b, R).forEach(c => {
    html += '<h4>' + cbEsc(c.spec.label || c.feature) + ' <span class="cb-dim">level ' + c.level + '</span></h4>'
      + '<div class="cb-cards">' + c.spec.options.map(o => '<button class="cb-card' + (c.value === o.value ? ' on' : '') + '" data-cb-fchoice="'
        + cbEsc(c.feature + '||' + o.value) + '"><b>' + cbEsc(o.label) + '</b><span>' + cbEsc(o.desc || '') + '</span></button>').join('') + '</div>';
  });
  // Subclass.
  if (sktClassLevels(b, R)[0].level >= cls.subclassLevel && !b.subclass) html += '<div class="cb-warn">Choose your ' + cbEsc(sktRulesInline(cls.subclassTitle)) + ' on the Class step.</div>';
  // ASI or feat.
  const multiAsi = sktIsMulticlass(b, R);
  sktAsiSlots(b, R).forEach(s => {
    const l = s.key;
    const p = b.asi[l] || {};
    const isFeat = p.type === 'feat';
    html += '<div class="cb-asi"><h4>' + (multiAsi ? cbEsc(_sktTitle(s.cls)) + ' ' : 'Level ') + s.level + '</h4><div class="cb-seg">'
      + '<button class="' + (p.type === 'asi' ? 'on' : '') + '" data-cb-asitype="' + l + ':asi">Ability Score Improvement</button>'
      + '<button class="' + (isFeat ? 'on' : '') + '" data-cb-asitype="' + l + ':feat">A feat</button></div>';
    if (p.type === 'asi'){
      const inc = p.inc || {};
      const sel = (slot) => {
        const keys = Object.keys(inc); const cur = slot === 0 ? keys[0] || '' : (keys[1] || (inc[keys[0]] === 2 ? keys[0] : ''));
        return '<select class="cb-sel" data-cb-asiab="' + l + ':' + slot + '"><option value="">—</option>' + SKT_ABS.map(k => '<option value="' + k + '"' + (cur === k ? ' selected' : '') + '>' + cbAbLabel(k) + '</option>').join('') + '</select>';
      };
      html += '<div class="cb-row"><label class="cb-f">+1' + sel(0) + '</label><label class="cb-f">+1' + sel(1) + '</label></div><div class="cb-dim">Pick the same ability twice for +2.</div>';
    } else if (isFeat){
      const pre = f => sktFeatPrereq(R, Object.assign({}, b, { level: s.primary ? s.level : b.level }), f, CB.rec);
      const taken = new Set(sktBuildFeatNames(b, R));
      // 2024: "the Ability Score Improvement feat or another feat of your
      // choice for which you qualify" — a general feat, an origin feat (no
      // prerequisite, so anyone qualifies), a fighting style feat for a class
      // with Fighting Style, an epic boon from 19th. Only general feats were
      // offered.
      const pool = R.feats.filter(f => (R.edition === '2014' || f.category === 'G' || f.category === 'O' || f.category === 'FS' || (s.level >= 19 && f.category === 'EB'))
                                    && (f.repeatable || p.feat === f.name || !taken.has(f.name))
                                    && (sktBookOk(b, f) || p.feat === f.name)
                                    && (b.showAllFeats || p.feat === f.name || pre(f).ok));
      html += cbFeatPicker({ key: 'asi:' + l, attr: 'cb-asifeat', val: l, pool, cur: p.feat, pre })
        + '<label class="cb-inline"><input type="checkbox" data-cb-qualified' + (b.showAllFeats ? '' : ' checked') + '> Only feats this character qualifies for</label>';
      { const pf = p.feat && sktRulesFeat(R, p.feat), q = pf && pre(pf); if (q && q.text) html += '<div class="' + (q.ok ? 'cb-dim' : 'cb-warn') + '">Prerequisite: ' + cbEsc(q.text) + '</div>'; }
      const f = p.feat && sktRulesFeat(R, p.feat);
      const fk = (sktBuildFeatEntries(b, R).find(e => e.src === 'asi:' + l) || {}).key || (f && f.name);
      if (f){
        const ch = cbFeatAbilityChoice(f);
        if (ch){
          const cur = Object.keys((b.featChoices[fk] || {}).inc || {})[0] || '';
          const held = ch.savesToo ? cbSavesWithout(b, R, fk) : new Set();
          html += '<label class="cb-f">' + (ch.amount === 1 ? 'Increase by 1' : 'Increase') + (ch.savesToo ? ', and its saving throw' : '') + '<select class="cb-sel" data-cb-featab="' + cbEsc(fk) + ':' + ch.amount + '"><option value="">—</option>'
            + ch.from.map(k => '<option value="' + k + '"' + (cur === k ? ' selected' : '') + (ch.lacksSave && held.has(k) && cur !== k ? ' disabled' : '') + '>' + cbAbLabel(k) + (ch.savesToo && held.has(k) ? ' (save already proficient)' : '') + '</option>').join('') + '</select></label>';
        }
        html += cbFeatChoicesHtml(fk);
        html += cbFeatureText(sktRulesText(f.entries));
      }
    }
    html += '</div>';
  });
  // Other feats: outside the slots (a DM's gift, a campaign's bonus feat), as D&D Beyond's Manage Feats.
  { const xs = b.extraFeats || [], taken = new Set(sktBuildFeatNames(b, R));
    html += '<div class="cb-asi"><h4>Other feats</h4><div class="cb-dim">Feats outside the usual slots — one your DM granted, or a campaign’s bonus feat.</div>';
    xs.forEach((n, i) => {
      const f = sktRulesFeat(R, n), fk = (sktBuildFeatEntries(b, R).find(e => e.src === 'extra:' + i) || {}).key || n;
      html += '<div class="cb-row"><b>' + cbEsc(n) + '</b> <button class="btn small" data-cb-xfeatdel="' + i + '">Remove</button></div>';
      if (f){
        const ch = cbFeatAbilityChoice(f);
        if (ch){
          const cur = Object.keys((b.featChoices[fk] || {}).inc || {})[0] || '';
          const held = ch.savesToo ? cbSavesWithout(b, R, fk) : new Set();
          html += '<label class="cb-f">' + (ch.amount === 1 ? 'Increase by 1' : 'Increase') + (ch.savesToo ? ', and its saving throw' : '') + '<select class="cb-sel" data-cb-featab="' + cbEsc(fk) + ':' + ch.amount + '"><option value="">—</option>'
            + ch.from.map(k => '<option value="' + k + '"' + (cur === k ? ' selected' : '') + (ch.lacksSave && held.has(k) && cur !== k ? ' disabled' : '') + '>' + cbAbLabel(k) + (ch.savesToo && held.has(k) ? ' (save already proficient)' : '') + '</option>').join('') + '</select></label>';
        }
        html += cbFeatChoicesHtml(fk);
      }
    });
    html += cbFeatPicker({ key: 'xfeat', attr: 'cb-xfeatadd', val: '', pool: R.feats.filter(f => (f.repeatable || !taken.has(f.name)) && sktBookOk(b, f)), add: true })
      + '</div>'; }
  // Optional features: invocations, metamagic, fighting styles, pact boons.
  sktOptionalChoices(b, R).forEach(o => {
    const have = (b.optional[o.name] || []);
    const pool = o.kind === 'feat'
      ? R.feats.filter(f => o.types.some(t => String(f.category).split(':')[0] === t.split(':')[0]) && (String(f.category) === 'FS' || o.types.includes(f.category)))
          .filter(f => sktBookOk(b, f) || have.includes(f.name))
      : (() => {
          const all = R.optional.filter(x => (x.featureType || []).some(t => o.types.includes(t)));
          const inBooks = all.filter(x => sktBookOk(b, x) || have.includes(x.name) || (o.src && x.source === o.src));
          // Never fewer than must be chosen: a College of Swords bard's two
          // styles are the 2014 handbook's, from a Xanathar's subclass.
          return inBooks.length >= o.count ? inBooks : all;
        })();
    // Only what the character qualifies for, as D&D Beyond: Thirsting Blade
    // waits for 5th level and Pact of the Blade, Agonizing Blast for Eldritch
    // Blast. These were all offered with the prerequisite as a note beside
    // them. The same switch as the feat picker shows the rest.
    const pre = x => o.kind === 'feat' ? { ok: true, text: '' } : sktOptionalPrereq(R, b, x);
    const shown = pool.filter(x => b.showAllFeats || have.includes(x.name) || pre(x).ok);
    const hidden = pool.length - shown.length;
    html += '<h4>' + cbEsc(o.name) + '</h4>' + cbCounter(have.length, o.count, 'chosen')
      + cbOptPicker({ key: 'opt:' + o.name, attr: 'cb-opt-' + cbSlug(o.name), pool: shown, have, max: o.count, pre })
      + (hidden || b.showAllFeats ? '<label class="cb-inline"><input type="checkbox" data-cb-qualified' + (b.showAllFeats ? '' : ' checked') + '> Only options this character qualifies for' + (hidden ? ' <span class="cb-dim">(' + hidden + ' more)</span>' : '') + '</label>' : '');
    have.forEach(n => {
      const x = pool.find(p => p.name === n); if (!x) return;
      const q = pre(x);
      if (!q.ok) html += '<div class="cb-warn">' + cbEsc(n) + ' needs ' + cbEsc(q.text) + '</div>';
    });
  });
  // 2024 weapon masteries.
  const mc = cbMasteryCount();
  if (mc){
    const weapons = cbMasteryOptions(CB.rec);
    html += '<h4>Weapon Mastery</h4><div class="cb-dim">Use the mastery property of ' + mc + ' kinds of weapon.</div>'
      + cbCounter((b.masteries || []).length, mc, 'chosen')
      + cbChecks(weapons.map(n => ({ value: n.toLowerCase(), label: n + ' — ' + String((R.items[n.toLowerCase()].mastery || [''])[0]).split('|')[0] })), b.masteries || [], mc, 'cb-mastery');
  }
  return html;
};
function cbSlug(s){ return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-'); }
function cbPrereqNote(x){
  const p = (x.prerequisite || [])[0]; if (!p) return '';
  if (p.level) return ' (level ' + (p.level.level || p.level) + '+' + (p.item ? ' · ' + p.item[0] : '') + ')';
  if (p.item) return ' (' + p.item[0] + ')';
  if (p.pact) return ' (' + p.pact + ')';
  if (p.spell) return ' (needs ' + String(p.spell[0]).split('|')[0].replace(/#c$/, '') + ')';
  return '';
}
// What a feat does, in a line, from the feat's own parts: its first benefit
// and what it does (a 2024 feat: "Initiative Proficiency: When you roll
// Initiative…", and how many more), else its first listed benefit (most
// 2014 feats), else the first sentence with a rule in it — not the flavour
// line ("You have inexplicable luck…") or "You gain the following benefits".
// Worked out once per feat: each row asks twice on every redraw, and three
// open lists of seventy made a tap take a third of a second on a phone.
const _cbFeatSumCache = new WeakMap();
function cbFeatSummary(f){
  if (!f) return '';
  if (typeof f === 'object' && _cbFeatSumCache.has(f)) return _cbFeatSumCache.get(f);
  const out = _cbFeatSummary(f);
  if (typeof f === 'object') _cbFeatSumCache.set(f, out);
  return out;
}
function _cbFeatSummary(f){
  const T = x => sktRulesText(Array.isArray(x) ? x : [x]).replace(/\s+/g, ' ').trim();
  const first = t => (String(t).split(/(?<=[.!?])\s+/)[0] || String(t));
  const named = [], items = [], plain = [];
  const walk = list => (list || []).forEach(e => {
    if (typeof e === 'string') plain.push(T(e));
    else if (e && e.name && e.entries){ if (!/^(Ability Score (Increase|Improvement)|Repeatable)/i.test(e.name)) named.push({ name: e.name, text: T(e.entries) }); }
    else if (e && e.type === 'list') (e.items || []).forEach(i => items.push(typeof i === 'string' ? T(i) : ((i.name ? i.name + ' ' : '') + T(i.entries || i.entry || ''))));
    else if (e && e.entries) walk(e.entries);
  });
  walk(f.entries);
  let out;
  if (named.length) out = sktRulesInline(named[0].name) + ': ' + first(named[0].text) + (named.length > 1 ? ' (+' + (named.length - 1) + ' more)' : '');
  else if (items.length) out = first(items[0]) + (items.length > 1 ? ' (+' + (items.length - 1) + ' more)' : '');
  else {
    const sent = plain.join(' ').split(/(?<=[.!?:])\s+/).filter(x => x && !/following benefits/i.test(x));
    const at = Math.max(0, sent.findIndex(x => /\d|advantage|bonus|proficien|resistan|spell|you can|increase|reroll|reaction/i.test(x)));
    out = sent[at] || '';
    // "…to that spell's damage" needs the sentence that names the spell.
    if (at > 0 && /\b(that|this|those)\b/i.test(out)) out = sent[at - 1] + ' ' + out;
  }
  if (out.length > 160) out = out.slice(0, 157).replace(/\s+\S*$/, '') + '…';
  return out;
}
// Choosing a feat, as D&D Beyond does it: every feat in a list you can
// search, each with a line on what it does and its prerequisite; its name
// opens the whole text. They were names in a dropdown, and what a feat did
// was shown only once it had been picked.
//   o.key   — this picker's own name (state: search, open text, "change")
//   o.attr  — the data attribute the choice is saved through, and o.val its value
//   o.pool  — the feats offered; o.cur the one chosen; o.pre(f) → { ok, text }
//   o.none  — a label for choosing none; o.add — a list that adds (Other feats)
function cbFeatPicker(o){
  const R = CB.R, key = o.key, cur = o.cur || '';
  const pre = o.pre || (() => ({ ok: true, text: '' }));
  CB.featOpen = CB.featOpen || {}; CB.featQ = CB.featQ || {};
  const cf = cur && sktRulesFeat(R, cur);
  if (o.add && !CB.featOpen[key]) return '<button class="btn small cb-featadd" data-cb-featchange="' + cbEsc(key) + '">+ Add a feat</button>';
  if (cur && !CB.featOpen[key]){
    return '<div class="cb-featcard"><div class="cb-featcard-h"><b>' + cbEsc(cur) + '</b>'
      + (cf && cf.core === false ? '<span class="cb-dim">' + cbEsc(cf.source) + '</span>' : '')
      + '<button class="btn small" data-cb-featchange="' + cbEsc(key) + '">Change</button></div>'
      + (cf ? '<div class="cb-featsum">' + cbEsc(cbFeatSummary(cf)) + '</div>' : '') + '</div>';
  }
  const q = CB.featQ[key] || '';
  const hit = f => !q || (f.name + ' ' + cbFeatSummary(f)).toLowerCase().includes(q.toLowerCase());
  const name = 'fp-' + cbSlug(key);
  const row = (f) => {
    const on = f.name === cur, pq = pre(f), open = CB.featInfo === key + '|' + f.name;
    return '<div class="cb-featrow' + (on ? ' on' : '') + (pq.ok ? '' : ' dim') + '" data-find="' + cbEsc((f.name + ' ' + cbFeatSummary(f)).toLowerCase()) + '"' + (hit(f) ? '' : ' hidden') + '>'
      + '<input type="radio" name="' + name + '" data-' + o.attr + '="' + cbEsc(o.val || '') + '" value="' + cbEsc(f.name) + '"' + (on ? ' checked' : '') + ' aria-label="Choose ' + cbEsc(f.name) + '">'
      + '<button class="cb-featrow-n" data-cb-featinfo="' + cbEsc(key + '|' + f.name) + '" aria-expanded="' + open + '"><b>' + cbEsc(f.name) + '</b>'
      + (f.core === false ? ' <span class="cb-dim">' + cbEsc(f.source) + '</span>' : '')
      + (pq.text ? ' <i class="' + (pq.ok ? 'cb-featpre' : 'cb-featneed') + '">' + (pq.ok ? '' : 'needs ') + cbEsc(pq.text) + '</i>' : '')
      + '<span class="cb-featsum">' + cbEsc(cbFeatSummary(f)) + '</span></button>'
      + (open ? '<div class="cb-feattext">' + cbFeatureText(sktRulesText(f.entries), true) + '</div>' : '')
      + '</div>';
  };
  return '<div class="cb-featpick">'
    + '<div class="cb-featpick-h"><input type="search" class="cb-featq" data-cb-featq="' + cbEsc(key) + '" value="' + cbEsc(q) + '" placeholder="Search ' + o.pool.length + ' feats" aria-label="Search feats">'
    + (cur || o.add ? '<button class="btn small" data-cb-featdone="' + cbEsc(key) + '">' + (o.add ? 'Cancel' : 'Keep ' + cbEsc(cur)) + '</button>' : '') + '</div>'
    + '<div class="cb-featlist" data-cb-featlist="' + cbEsc(key) + '">'
    + (o.none ? '<div class="cb-featrow' + (!cur ? ' on' : '') + '" data-find=""><input type="radio" name="' + name + '" data-' + o.attr + '="' + cbEsc(o.val || '') + '" value=""' + (!cur ? ' checked' : '') + ' aria-label="' + cbEsc(o.none) + '"><span class="cb-featrow-n"><b>' + cbEsc(o.none) + '</b></span></div>' : '')
    + o.pool.map(row).join('')
    + '</div><div class="cb-dim cb-featnone"' + (o.pool.some(hit) ? ' hidden' : '') + '>No feats match.</div></div>';
}
// The same list for picks made by count: invocations, maneuvers, metamagic,
// fighting styles, infusions. A box each instead of a radio; the same line
// of what it does, and the name opens its text. They were names in a grid,
// and what one did showed only once it was ticked.
function cbOptPicker(o){
  const key = o.key, have = o.have || [], full = have.length >= o.max;
  const pre = o.pre || (() => ({ ok: true, text: '' }));
  const q = (CB.featQ = CB.featQ || {})[key] || '';
  const hit = x => !q || (x.name + ' ' + cbFeatSummary(x)).toLowerCase().includes(q.toLowerCase());
  const row = x => {
    const on = have.includes(x.name), pq = pre(x), open = CB.featInfo === key + '|' + x.name;
    return '<div class="cb-featrow' + (on ? ' on' : '') + (pq.ok ? '' : ' dim') + '" data-find="' + cbEsc((x.name + ' ' + cbFeatSummary(x)).toLowerCase()) + '"' + (hit(x) ? '' : ' hidden') + '>'
      + '<input type="checkbox" data-' + o.attr + '="' + cbEsc(x.name) + '"' + (on ? ' checked' : '') + (!on && full ? ' disabled' : '') + ' aria-label="' + cbEsc(x.name) + '">'
      + '<button class="cb-featrow-n" data-cb-featinfo="' + cbEsc(key + '|' + x.name) + '" aria-expanded="' + open + '"><b>' + cbEsc(x.name) + '</b>'
      + (x.core === false ? ' <span class="cb-dim">' + cbEsc(x.source) + '</span>' : '')
      + (pq.text ? ' <i class="' + (pq.ok ? 'cb-featpre' : 'cb-featneed') + '">' + (pq.ok ? '' : 'needs ') + cbEsc(pq.text) + '</i>' : '')
      + '<span class="cb-featsum">' + cbEsc(cbFeatSummary(x)) + '</span></button>'
      + (open ? '<div class="cb-feattext">' + cbFeatureText(sktRulesText(x.entries), true) + '</div>' : '')
      + '</div>';
  };
  // Chosen first, so what the character has is at the top of a long list.
  const list = o.pool.filter(x => have.includes(x.name)).concat(o.pool.filter(x => !have.includes(x.name)));
  return '<div class="cb-featpick">'
    + (o.pool.length > 8 ? '<div class="cb-featpick-h"><input type="search" class="cb-featq" data-cb-featq="' + cbEsc(key) + '" value="' + cbEsc(q) + '" placeholder="Search ' + o.pool.length + '" aria-label="Search"></div>' : '')
    + '<div class="cb-featlist">' + list.map(row).join('') + '</div>'
    + '<div class="cb-dim cb-featnone"' + (o.pool.some(hit) ? ' hidden' : '') + '>Nothing matches.</div></div>';
}
// A feat's skill, tool, language, weapon and expertise picks.
function cbFeatChoicesHtml(featName){
  const R = CB.R, b = CB.build;
  const f = sktRulesFeat(R, featName); if (!f) return '';
  const key = / #\d+$/.test(featName) ? featName : f.name;
  const fc = sktFeatChoices(R, b, key, CB.rec);
  const ch = b.featChoices[key] || {};
  const label = v => v.startsWith('s:') ? SKT_SKILL_LABEL[v.slice(2)] : v.startsWith('t:') ? v.slice(2) : (SKT_SKILL_LABEL[v] || _sktTitle(v));
  return fc.choices.map(c => {
    const picked = c.kind === 'skillsTools' ? [...(ch.skills || []).map(s => 's:' + s), ...(ch.tools || []).map(t => 't:' + t)] : (ch[c.kind] || []);
    return '<div class="cb-fc"><div class="cb-dim">' + cbEsc(key) + ': choose ' + c.count + ' ' + c.label + (c.count === 1 ? '' : 's') + '</div>'
      + cbChecks(c.options.map(o => ({ value: key + '||' + c.kind + '||' + o, label: label(o) })), picked.map(o => key + '||' + c.kind + '||' + o), c.count, 'cb-fc') + '</div>';
  }).join('');
}
function cbFeatAbilityChoice(f){
  for (const a of (f.ability || [])){
    if (a.choose) return { from: a.choose.from || SKT_ABS, amount: a.choose.amount || 1,
      // Resilient: the ability raised is the save gained; in 2024 it must be
      // one "in which you lack saving throw proficiency".
      savesToo: (f.saves || []).some(x => x && x.choose), lacksSave: /lack saving throw proficiency/i.test(a.choose.entry || '') };
  }
  return null;
}
// The saves a character has from everything but this feat's own pick.
function cbSavesWithout(b, R, fk){
  const c = JSON.parse(JSON.stringify(b)); if (c.featChoices && c.featChoices[fk]){ delete c.featChoices[fk].inc; delete c.featChoices[fk].save; }
  return new Set(sktComputeCharacter(c, R).sheet.saveProf || []);
}

// Search and filters for every spell list on the Spells step; the chosen
// spells always stay in view.
function cbSpellFilterHtml(){
  const schools = { A: 'Abjuration', C: 'Conjuration', D: 'Divination', E: 'Enchantment', V: 'Evocation', I: 'Illusion', N: 'Necromancy', T: 'Transmutation' };
  return '<div class="cb-spfilter"><input data-cb-spq placeholder="Search spells…" value="' + cbEsc(CB.spQ || '') + '">'
    + '<select class="cb-sel" data-cb-spschool><option value="">Any school</option>' + Object.keys(schools).map(k => '<option value="' + k + '"' + (CB.spSchool === k ? ' selected' : '') + '>' + schools[k] + '</option>').join('') + '</select>'
    + '<label class="cb-inline"><input type="checkbox" data-cb-spritual' + (CB.spRitual ? ' checked' : '') + '> Ritual</label>'
    + '<label class="cb-inline"><input type="checkbox" data-cb-spconc' + (CB.spConc ? ' checked' : '') + '> Concentration</label></div>';
}
function cbSpellPass(name, chosen){
  if ((chosen || []).includes(name)) return true;
  const s = sktRulesSpell(CB.R, name); if (!s) return true;
  if (CB.spQ && !s.name.toLowerCase().includes(CB.spQ.toLowerCase())) return false;
  if (CB.spSchool && s.school !== CB.spSchool) return false;
  if (CB.spRitual && !s.ritual) return false;
  if (CB.spConc && !s.concentration) return false;
  return true;
}
function cbSpellInfoHtml(name){
  const s = sktRulesSpell(CB.R, name); if (!s) return '';
  const lvl = s.level ? 'level ' + s.level : 'cantrip';
  return '<div class="cb-spinfo"><b>' + cbEsc(s.name) + '</b> <span class="cb-dim">' + cbEsc(lvl + (s.concentration ? ' · concentration' : '') + (s.ritual ? ' · ritual' : '')) + '</span>'
    + '<button class="cb-x" data-cb-spinfo="" aria-label="Close">✕</button>' + cbFeatureText(typeof csSpellText === 'function' ? csSpellText(s) : sktRulesText(s.entries), true) + '</div>';
}
// A wizard's Spell Mastery and Signature Spells, from the spellbook.
function cbWizardPicksHtml(){
  const picks = sktFeatureSpellPicks(CB.build, CB.R);
  return picks.map(x => '<h4>' + cbEsc(x.feature) + ' <span class="cb-dim">' + x.level + (x.level === 1 ? 'st' : x.level === 2 ? 'nd' : 'rd') + ' level</span></h4>'
    + (x.options.length ? cbSpellChecks(x.options, x.picked.map(n => x.level + '|' + n), x.count, 'cb-wizpick', n => x.level + '|' + n) : '<div class="cb-dim">Write a spell of this level into the spellbook first.</div>')).join('');
}
// A 2014 bard's Magical Secrets: spells from any class.
function cbSecretsHtml(){
  const ms = sktMagicalSecrets(CB.build, CB.R);
  if (!ms) return '';
  return '<h4>Magical Secrets</h4><div class="cb-dim">Spells from any class, cantrips included; they count as bard spells.</div>'
    + cbCounter(ms.picked.length, ms.count, 'chosen') + cbSpellChecks(ms.options, ms.picked, ms.count, 'cb-secret');
}
// A warlock's Mystic Arcanum: one spell of each level it has reached.
function cbArcanumHtml(){
  const b = CB.build, R = CB.R, lvls = sktArcanumLevels(b, R);
  if (!lvls.length) return '';
  return '<h4>Mystic Arcanum</h4><div class="cb-dim">One spell of each level, cast once per long rest without a slot.</div>'
    + lvls.map(lv => '<div class="cb-spl"><span class="cb-spl-l">Level ' + lv + '</span>'
      + cbSpellChecks(sktArcanumOptions(b, R, lv), (b.arcanum || {})[lv] ? [lv + '|' + b.arcanum[lv]] : [], 1, 'cb-arcanum', n => lv + '|' + n) + '</div>').join('');
}
// A checklist of spells, each with a button to read it.
// block(n): why that spell can't be added now (a 2014 Eldritch Knight's
// any-school picks used up), or nothing.
function cbSpellChecks(options, chosen, max, attr, valueOf, block){
  valueOf = valueOf || (n => n);
  const shown = options.filter(n => cbSpellPass(n, chosen.map ? chosen.map(x => String(x).split('|').pop()) : []));
  const vals = chosen;
  // (Table rules: the limits off — as many as the player likes.)
  // (one always prepared anyway doesn't count: see sktPickedSpells)
  const sp = CB.R ? chosen.filter(x => attr === 'cb-spell' || (attr === 'cb-mcspell' && String(x).split('|')[1] === 'spells')).map(x => String(x).split('|').pop()) : [];
  const counted = vals.length - (sp.length ? sp.length - sktPickedSpells(CB.build, CB.R, sp).length : 0);
  const full = max != null && counted >= max && sktRuleOn('spellLimits');
  if (!shown.length) return '<div class="cb-dim">No spells match.</div>';
  // A spell's text opens right under it, across the list (it opened above
  // the whole list, and the step scrolled up to it — away from your place).
  return '<div class="cb-checks">' + shown.map(n => {
    const v = valueOf(n), on = vals.includes(v), why = !on && block ? block(n) : null, dis = !on && (full || !!why);
    return '<label class="cb-check' + (on ? ' on' : '') + (dis ? ' dim' : '') + '"' + (why ? ' title="' + cbEsc(why) + '"' : '') + '><input type="checkbox" data-' + attr + '="' + cbEsc(v) + '"' + (on ? ' checked' : '') + (dis ? ' disabled' : '') + '>'
      + '<span>' + cbEsc(n) + ((CB.R && (sktRulesSpell(CB.R, n) || {}).from2024) ? ' <i class="cb-tag-2024" title="First printed in the 2024 Player’s Handbook">2024</i>' : '') + '</span><button class="cb-spi" data-cb-spinfo="' + cbEsc(n) + '" data-cb-spin="' + cbEsc(attr) + '" title="What it does" aria-label="About ' + cbEsc(n) + '">i</button></label>'
      + (CB.spInfo === n && CB.spInfoIn === attr ? cbSpellInfoHtml(n) : '');
  }).join('') + '</div>';
}
CB_RENDER.spells = () => {
  const b = CB.build, R = CB.R;
  const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
  const fromFeats = cbFeatSpellsHtml();
  if (!sc) return '<h3>Spells</h3>' + (fromFeats || '<div class="cb-dim">This character does not cast spells yet.</div>');
  if (sc.classes && !sc.classes[0].primary) return '<h3>Spells</h3><div class="cb-note">Spell slots: ' + cbSlotText(sc) + '</div>' + cbMultiSpellsHtml() + fromFeats;
  const want = sc.prepared || sc.known;
  const maxLv = sc.classes ? sc.classes[0].sc.maxSpellLevel : sc.maxSpellLevel;
  const always = sktBuildAlwaysPrepared(b, R);
  let html = '<h3>Spells</h3>' + cbWith2024Toggle() + cbSpellFilterHtml() + '<div class="cb-note">' + cbAbLabel(sc.ability) + ' · save DC ' + sc.dc + ' · attack ' + sktSigned(sc.attack)
    + ' · slots ' + (Object.keys(sc.slots).map(l => sc.slots[l] + '×' + l + (l === '1' ? 'st' : l === '2' ? 'nd' : l === '3' ? 'rd' : 'th')).join(', ') || '—') + '</div>';
  if (sc.cantrips){
    html += '<h4>Cantrips</h4>' + cbCounter((b.cantrips || []).length, sc.cantrips, 'chosen') + cbChosenLine(b.cantrips)
      + cbSpellChecks(sktSpellOptions(R, b, 0).map(s => s.name), b.cantrips || [], sc.cantrips, 'cb-cantrip');
  }
  // A wizard writes spells into a book, and prepares from the book — the
  // whole wizard list was on offer before.
  const book = sc.spellbook ? (b.spellbook && b.spellbook.length ? b.spellbook : (b.spells || [])) : null;
  if (sc.spellbook){
    html += '<h4>Spellbook</h4><div class="cb-dim">Six spells at 1st level, two more each level after. You prepare from these.</div>'
      + cbCounter(book.length, sc.spellbook, 'in the book') + cbChosenLine(book);
    html += cbSpellRows(R, maxLv, book, lv => sktSpellOptions(R, b, lv).map(s => s.name).filter(n => !always.includes(n)), opts => cbSpellChecks(opts, book, sc.spellbook, 'cb-book'));
  }
  if (want){
    html += '<h4>' + (sc.prepared ? 'Prepared spells' : 'Spells known') + '</h4>' + cbCounter(sktPickedSpells(b, R, b.spells).length, want, 'chosen') + cbChosenLine(b.spells);
    // A 2014 Eldritch Knight or Arcane Trickster: two schools, and a few from any.
    const lim = sktSchoolLimit(b, R);
    let block = null;
    if (lim){
      html += '<div class="' + (lim.off > lim.free ? 'cb-warn' : 'cb-dim') + '">' + cbEsc(lim.text.charAt(0).toUpperCase() + lim.text.slice(1)) + ' spells, but for ' + lim.free + ' from any school (' + lim.off + ' chosen).</div>';
      if (lim.off >= lim.free) block = n => lim.outside(n) ? 'Not ' + lim.text + ': your any-school spells are chosen' : null;
    }
    if (book){
      const opts = book.filter(n => !always.includes(n));
      html += opts.length ? cbSpellChecks(opts, b.spells || [], want, 'cb-spell') : '<div class="cb-dim">Write spells into the book first.</div>';
    } else html += cbSpellRows(R, maxLv, b.spells, lv => sktSpellOptions(R, b, lv).map(s => s.name).filter(n => !always.includes(n)), opts => cbSpellChecks(opts, b.spells || [], want, 'cb-spell', null, block));
  }
  if (always.length) html += '<h4>Always prepared</h4><div class="cb-dim">' + cbEsc(always.join(', ')) + '</div>';
  return html + cbSecretsHtml() + cbArcanumHtml() + cbWizardPicksHtml() + cbMultiSpellsHtml() + fromFeats;
};
// The levels to list: up to what the class casts, and past it for any
// picked spell that's now too high (a lower level), showing only those.
function cbSpellRows(R, maxLv, chosen, optsAt, row){
  const lv = n => (sktRulesSpell(R, n) || {}).level || 0;
  const top = Math.max(maxLv, ...(chosen || []).map(lv));
  let h = '';
  for (let l = 1; l <= top; l++){
    const high = l > maxLv, opts = high ? (chosen || []).filter(n => lv(n) === l) : optsAt(l);
    if (opts.length) h += '<div class="cb-spl"><span class="cb-spl-l">Level ' + l + (high ? ' · too high' : '') + '</span>' + row(opts) + '</div>';
  }
  return h;
}
// The picks by name under their counter. The list below is every spell on
// offer, alphabetical, so "3 / 3 chosen" said how many but not which
// without scrolling the whole of it.
function cbChosenLine(list){
  const l = (list || []).filter(Boolean);
  return l.length ? '<div class="cb-chosen">' + l.slice().sort().map(cbEsc).join(' · ') + '</div>' : '';
}
function cbSlotText(sc){
  return Object.keys(sc.slots).map(l => sc.slots[l] + '×' + l + (l === '1' ? 'st' : l === '2' ? 'nd' : l === '3' ? 'rd' : 'th')).join(', ') || '—';
}
// Another class's spells, from its own list and at its own level.
function cbMultiSpellsHtml(){
  const b = CB.build, R = CB.R;
  const sc = sktBuildSpellcasting(b, R, sktBuildAbilities(b, R));
  if (!sc || !sc.classes) return '';
  return sc.classes.filter(x => !x.primary).map(x => {
    const i = b.multi.indexOf(x.entry), m = x.entry || {}, s = x.sc, v = x.view;
    const lim = sktSchoolLimit(v, R);
    const block = lim && lim.off >= lim.free ? n => (lim.outside(n) ? 'Not ' + lim.text + ': your any-school spells are chosen' : null) : null;
    const chk = (opts, chosen, max, kind) => cbSpellChecks(opts, (chosen || []).map(n => i + '|' + kind + '|' + n), max, 'cb-mcspell', n => i + '|' + kind + '|' + n, kind === 'spells' ? block : null);
    const always = sktBuildAlwaysPrepared(v, R);
    let h = '<h3>' + cbEsc(_sktTitle(x.cls)) + ' spells</h3><div class="cb-note">' + cbAbLabel(s.ability) + ' · save DC ' + s.dc + ' · attack ' + sktSigned(s.attack) + '</div>';
    if (s.cantrips) h += '<h4>Cantrips</h4>' + cbCounter((m.cantrips || []).length, s.cantrips, 'chosen') + cbChosenLine(m.cantrips) + chk(sktSpellOptions(R, v, 0).map(o => o.name), m.cantrips, s.cantrips, 'cantrips');
    const book = s.spellbook ? (m.spellbook && m.spellbook.length ? m.spellbook : (m.spells || [])) : null;
    if (s.spellbook){
      h += '<h4>Spellbook</h4>' + cbCounter(book.length, s.spellbook, 'in the book') + cbChosenLine(book);
      h += cbSpellRows(R, s.maxSpellLevel, book, lv => sktSpellOptions(R, v, lv).map(o => o.name).filter(n => !always.includes(n)), opts => chk(opts, book, s.spellbook, 'spellbook'));
    }
    const want = s.prepared || s.known;
    if (want){
      h += '<h4>' + (s.prepared ? 'Prepared spells' : 'Spells known') + '</h4>' + cbCounter(sktPickedSpells(b, R, m.spells).length, want, 'chosen') + cbChosenLine(m.spells)
        + (lim ? '<div class="' + (lim.off > lim.free ? 'cb-warn' : 'cb-dim') + '">' + cbEsc(lim.text.charAt(0).toUpperCase() + lim.text.slice(1)) + ' spells, but for ' + lim.free + ' from any school (' + lim.off + ' chosen).</div>' : '');
      if (book) h += chk(book.filter(n => !always.includes(n)), m.spells, want, 'spells');
      else h += cbSpellRows(R, s.maxSpellLevel, m.spells, lv => sktSpellOptions(R, v, lv).map(o => o.name).filter(n => !always.includes(n)), opts => chk(opts, m.spells, want, 'spells'));
    }
    if (always.length) h += '<h4>Always prepared</h4><div class="cb-dim">' + cbEsc(always.join(', ')) + '</div>';
    return h;
  }).join('');
}
// The spells a feat or a species grants: which list (unless fixed), the
// casting ability where it is a choice, and each pick. `key` is the feat's
// name, or '@species'.
function cbFeatSpellsHtml(){
  return sktFeatSpells(CB.build, CB.R).map(g => cbGrantHtml(g, g.feat, 'From ' + g.feat)).join('');
}
function cbGrantHtml(g, key, title){
  let h = '<h4>' + cbEsc(title) + '</h4>';
  if (!g.listFixed){
    h += '<label class="cb-f">Spell list<select class="cb-sel" data-cb-fslist="' + cbEsc(key) + '"><option value="">Choose…</option>'
      + g.blocks.map(x => '<option' + (g.block && g.block.name === x.name ? ' selected' : '') + '>' + cbEsc(x.name) + '</option>').join('') + '</select></label>';
  }
  if (!g.block) return h;
  if (g.abilityChoices){
    h += '<label class="cb-f">Casting ability<select class="cb-sel" data-cb-fsab="' + cbEsc(key) + '"><option value="">—</option>'
      + g.abilityChoices.map(k => '<option value="' + k + '"' + (g.ability === k ? ' selected' : '') + '>' + cbAbLabel(k) + '</option>').join('') + '</select></label>';
  }
  const fixed = g.spells.filter(n => !g.choices.some(c => c.picked.includes(n)));
  if (fixed.length) h += '<div class="cb-dim">You always have: ' + cbEsc(fixed.join(', ')) + (g.daily.length ? ' — ' + cbEsc(g.daily.join(', ')) + ' once per long rest' : '') + '</div>';
  g.choices.forEach(c => {
    const lvl = /level=0/.test(c.filter) ? 'cantrip' : 'spell';
    h += '<div class="cb-spl"><span class="cb-spl-l">' + c.count + ' ' + lvl + (c.count === 1 ? '' : 's') + (c.daily ? ' · once a day' : '') + '</span>'
      + cbChecks(c.options.map(n => ({ value: key + '||' + n, label: n })), c.picked.map(n => key + '||' + n), c.count, 'cb-fspell') + '</div>';
  });
  return h;
}

CB_RENDER.equipment = () => {
  const b = CB.build, R = CB.R;
  const cls = sktRulesClass(R, b.cls), bg = sktBuildBackground(R, b);
  let html = '<h3>Equipment</h3>';
  if ((b.equipment || {}).materialized){
    html += '<div class="cb-note">This character’s inventory is kept on their sheet now — what they carry, equipped and attuned. The starting kit no longer applies.</div>'
      + '<div class="cb-dim">Carrying: ' + cbEsc((b.items || []).map(m => m.name + ((m.qty || 1) > 1 ? ' ×' + m.qty : '')).join(' · ') || 'nothing') + '</div>';   // (· not a comma: "Instrument of the Bards, Cli Lyre" is one thing)
    const rec = CB.rec;
    return html + '<h4>Result</h4><div class="cb-note">AC ' + rec.ac + (rec.sheet.acSource ? ' (' + cbEsc(rec.sheet.acSource) + ')' : '') + '</div>';
  }
  const itemText = (it) => typeof it === 'string' ? _sktTitleCase(sktRefName(it))
    : it.value ? (it.value / 100) + ' gp'
    : it.item ? (it.quantity > 1 ? it.quantity + ' × ' : '') + (it.displayName || _sktTitleCase(sktRefName(it.item)))
    : it.special ? it.special : it.equipmentType ? _SKT_EQ_LABEL[it.equipmentType] || 'an item of your choice' : '';
  const blockHtml = (blocks, kind) => (blocks || []).map((block, i) => {
    const letters = Object.keys(block).filter(k => k !== '_');
    const fixed = (block._ || []).map(itemText).filter(Boolean).join(', ');
    const cur = kind === 'cls' ? (R.edition === '2024' ? b.equipment.cls : (b.equipment.clsBlocks || [])[i]) : (R.edition === '2024' ? b.equipment.bg : (b.equipment.bgBlocks || [])[i]);
    const chosen = letters.includes(cur) ? cur : letters[0];
    let out = '';
    if (letters.length){
      out += '<div class="cb-eqblock">' + letters.map(l => {
        const items = block[l];
        const picks = items.map((it, j) => it && it.equipmentType && l === chosen
          ? '<select class="cb-sel" data-cb-eqpick="' + kind + ':' + i + ':' + ((block._ || []).length + j) + '">' + sktEquipmentOptions(R, it.equipmentType).map(n => '<option title="' + cbEsc(cbItemBrief(n)) + '"' + ((b.equipment.picks || {})[kind + ':' + i + ':' + ((block._ || []).length + j)] === n.toLowerCase() || (!(b.equipment.picks || {})[kind + ':' + i + ':' + ((block._ || []).length + j)] && sktEquipmentDefault(R, it.equipmentType, b) === n.toLowerCase()) ? ' selected' : '') + ' value="' + cbEsc(n.toLowerCase()) + '">' + cbEsc(n) + (cbItemBrief(n) ? ' — ' + cbEsc(cbItemBrief(n)) : '') + '</option>').join('') + '</select>' : '').join('');
        return '<label class="cb-eqopt' + (l === chosen ? ' on' : '') + '"><input type="radio" name="eq-' + kind + '-' + i + '" data-cb-eq="' + kind + ':' + i + ':' + l + '"' + (l === chosen ? ' checked' : '') + '>'
          + '<b>(' + l.toUpperCase() + ')</b> ' + cbEsc(items.map(itemText).filter(Boolean).join(', ')) + picks + '</label>';
      }).join('') + '</div>';
    }
    if (fixed) out += '<div class="cb-dim">Also: ' + cbEsc(fixed) + '</div>';
    return out;
  }).join('');
  const goldAlt = R.edition === '2014' ? sktClassGold(cls) : null;
  const takingGold = goldAlt && typeof b.equipment.clsGold === 'number';
  if (goldAlt){
    html += '<h4>' + cbEsc(cls.name) + '</h4><div class="cb-seg"><button class="' + (takingGold ? '' : 'on') + '" data-cb-clsgold="kit">Take the equipment</button>'
      + '<button class="' + (takingGold ? 'on' : '') + '" data-cb-clsgold="gold">Take ' + cbEsc(goldAlt.text) + ' instead</button></div>';
    if (takingGold) html += '<div class="cb-row cb-goldrow"><label class="cb-f">Gold<input type="number" min="0" data-cb-clsgoldv value="' + b.equipment.clsGold + '"></label>'
      + '<button class="btn" data-cb-clsgold="roll">🎲 Roll ' + cbEsc(goldAlt.text) + '</button><button class="btn" data-cb-clsgold="avg">Average (' + goldAlt.avg + ')</button></div>'
      + '<div class="cb-dim">Buy gear with it under "Magic items and gear" below, or on the character sheet’s Inventory.</div>';
  }
  if (takingGold){ /* the class's kit is not taken */ }
  else if (cls && cls.equipment && Array.isArray(cls.equipment.defaultData)) html += (goldAlt ? '' : '<h4>' + cbEsc(cls.name) + '</h4>') + blockHtml(cls.equipment.defaultData, 'cls');
  else if (!cls) html += '<div class="cb-dim">Choose a class first.</div>';
  if (bg && (bg.equipment || []).length) html += '<h4>' + cbEsc(bg.name) + '</h4>' + blockHtml(bg.equipment, 'bg');
  html += cbGearHtml();
  const rec = CB.rec;
  const gold = sktBuildEquipment(b, R).gold;
  html += '<h4>Result</h4>' + (gold ? '<div class="cb-note">Starting gold: <b>' + gold + ' gp</b> — kept on the character</div>' : '') + '<div class="cb-note">AC ' + rec.ac + (rec.sheet.acSource ? ' (' + cbEsc(rec.sheet.acSource) + ')' : '') + '</div>'
    + '<div class="cb-attacks">' + rec.sheet.attacks.map(a => '<div class="cb-atk"><b>' + cbEsc(a.name) + '</b><span>' + cbEsc(a.atkBonus) + '</span><span>' + cbEsc(a.damage) + (a.versatile ? ' <i class="cb-dim">· ' + cbEsc(a.versatile) + ' two hands</i>' : '') + '</span>' + (a.mastery ? '<i>' + cbEsc(a.mastery) + '</i>' : '') + '</div>').join('') + '</div>';
  return html;
};
function _sktTitleCase(s){ return _sktTitle(s); }
// A weapon or armour in a line, for the kit's "a martial weapon of your
// choice": "1d8 slashing · 1d10 two hands · Sap", "AC 14 + Dex (max 2)".
// Those picks were bare names, with nothing to choose between them by.
function cbItemBrief(n){
  const i = CB && CB.R && CB.R.items[String(n).toLowerCase()]; if (!i) return '';
  const P = { F: 'finesse', L: 'light', H: 'heavy', R: 'reach', T: 'thrown', '2H': 'two-handed', A: 'ammunition', LD: 'loading' };
  const D = { S: 'slashing', P: 'piercing', B: 'bludgeoning' };
  const t = String(i.type || '').split('|')[0], bits = [];
  if (i.dmg1) bits.push(i.dmg1 + (D[String(i.dmgType || '').charAt(0)] ? ' ' + D[String(i.dmgType).charAt(0)] : ''));
  if (i.dmg2) bits.push(i.dmg2 + ' two hands');
  const props = (i.property || []).map(x => P[String(x).split('|')[0]]).filter(Boolean);
  if (props.length) bits.push(props.join(', '));
  if (i.ac) bits.push((t === 'S' ? '+' + i.ac + ' AC' : 'AC ' + i.ac) + (t === 'LA' ? ' + Dex' : t === 'MA' ? ' + Dex (max 2)' : ''));
  if (i.strength) bits.push('STR ' + i.strength);
  if (CB.R.edition === '2024' && (i.mastery || [])[0]) bits.push(String(i.mastery[0]).split('|')[0]);
  return bits.join(' · ');
}

// Magic items and gear given since the kit: a +1 longsword, magic armour, a
// Ring of Protection, a shield bought in town. Searched by name; a variant
// ("+1 Weapon", "Flame Tongue") asks which weapon or armour it is. There was
// no way to give a built character anything before.
function cbGearEntries(){
  const R = CB.R;
  // Plain weapons and armour need no download; the magic list does.
  const plain = Object.keys(R.items).filter(k => /^(M|R|LA|MA|HA|S)(\||$)/.test(String(R.items[k].type)))
    .map(k => ({ kind: 'base', name: R.items[k].name, base: k, rarity: '', source: R.items[k].source, text: '' }));
  return (CB.magic || []).concat(plain);
}
// The price of an item in copper, when the data has one.
function cbGearPrice(e, bases){
  if (!e) return 0;
  if (e.kind === 'base'){ const bi = CB.R.items[e.base]; return (bi && bi.value) || 0; }
  if (e.kind === 'variant'){ const bi = CB.magicBase && CB.R.items[CB.magicBase]; return bases && bi && e.value ? e.value + (bi.value || 0) : 0; }
  return e.value || 0;
}
function cbGearFind(name){
  const n = String(name || '').trim().toLowerCase();
  return n ? cbGearEntries().find(e => e.name.toLowerCase() === n) || null : null;
}
function cbGearHtml(){
  const b = CB.build, R = CB.R;
  if (CB.magicEd !== R.edition){
    CB.magic = null; CB.magicEd = R.edition;
    sktMagicLoad(R.edition).then(list => { if (CB && CB.magicEd === R.edition){ CB.magic = list; if (CB.step === 'equipment') cbRender(); } })
      .catch(e => { if (CB){ CB.magicErr = e.message; if (CB.step === 'equipment') cbRender(); } });
  }
  const items = b.items || [];
  const attuned = items.filter(m => m.reqAttune && m.attuned).length;
  let h = '<h4>Magic items and gear</h4><div class="cb-dim">Anything found or bought since: a +1 longsword, magic armour, a Ring of Protection, a shield. The sheet applies their bonuses. Up to three can be attuned.</div>';
  const e = cbGearFind(CB.magicQ);
  const bases = e && e.kind === 'variant' ? sktMagicBases(R, e) : null;
  h += '<div class="cb-row cb-gear-add"><input class="cb-grow" data-cb-magicq list="cb-magic-dl" placeholder="' + (CB.magic ? 'Search items…' : CB.magicErr ? 'Weapons and armour (the magic item list did not load)' : 'Loading the item list…') + '" value="' + cbEsc(CB.magicQ || '') + '">'
    + (bases ? '<select class="cb-sel" data-cb-magicbase><option value="">Which one?</option>' + bases.map(k => '<option value="' + cbEsc(k) + '"' + (CB.magicBase === k ? ' selected' : '') + '>' + cbEsc(R.items[k].name) + '</option>').join('') + '</select>' : '')
    + '<button class="btn" data-cb="magic-add"' + (e && (!bases || (CB.magicBase && bases.includes(CB.magicBase))) ? '' : ' disabled') + '>Add</button>'
    + (cbGearPrice(e, bases) ? '<button class="btn primary" data-cb="magic-buy">Buy (' + sktCoinText(cbGearPrice(e, bases)) + ')</button>' : '') + '</div>'
    + '<datalist id="cb-magic-dl">' + cbGearEntries().map(x => '<option value="' + cbEsc(x.name) + '">' + cbEsc(x.rarity || '') + '</option>').join('') + '</datalist>';
  if (e && e.text) h += '<div class="cb-note cb-gear-prev"><b>' + cbEsc(e.name) + '</b> <span class="cb-dim">' + cbEsc([e.rarity, e.reqAttune ? 'attunement' : ''].filter(Boolean).join(' · ')) + '</span>' + cbFeatureText(e.text) + '</div>';
  if (items.length){
    h += '<div class="cb-gear-list">' + items.map((m, i) => '<div class="cb-gear"><b>' + cbEsc(m.name) + '</b>'
      + (m.rarity ? ' <span class="cb-dim">' + cbEsc(m.rarity) + '</span>' : '')
      + (m.reqAttune ? '<label class="cb-inline"><input type="checkbox" data-cb-attune="' + i + '"' + (m.attuned ? ' checked' : '') + (!m.attuned && attuned >= 3 ? ' disabled' : '') + '> Attuned</label>' : '')
      + '<button class="btn" data-cb-itemdel="' + i + '" aria-label="Remove ' + cbEsc(m.name) + '">Remove</button></div>').join('') + '</div>'
      + (items.some(m => m.reqAttune) ? '<div class="cb-dim">Attuned: ' + attuned + ' of 3</div>' : '');
  }
  return h;
}
const _SKT_EQ_LABEL = { weaponMartial: 'a martial weapon', weaponMartialMelee: 'a martial melee weapon', weaponSimple: 'a simple weapon',
  weaponSimpleMelee: 'a simple melee weapon', weaponSimpleRanged: 'a simple ranged weapon', focusSpellcastingArcane: 'an arcane focus',
  focusSpellcastingDruidic: 'a druidic focus', focusSpellcastingHoly: 'a holy symbol', instrumentMusical: 'a musical instrument',
  toolArtisan: 'artisan’s tools', setGaming: 'a gaming set' };

const CB_ALIGNMENTS = ['Lawful Good', 'Neutral Good', 'Chaotic Good', 'Lawful Neutral', 'True Neutral', 'Chaotic Neutral', 'Lawful Evil', 'Neutral Evil', 'Chaotic Evil', 'Unaligned'];
const CB_DETAIL_LINES = [['gender', 'Gender'], ['age', 'Age'], ['height', 'Height'], ['weight', 'Weight'], ['eyes', 'Eyes'], ['hair', 'Hair'], ['skin', 'Skin'], ['faith', 'Faith'], ['lifestyle', 'Lifestyle']];
const CB_DETAIL_TEXT = [['appearance', 'Appearance'], ['personality', 'Personality traits'], ['ideals', 'Ideals'], ['bonds', 'Bonds'], ['flaws', 'Flaws'],
                        ['allies', 'Allies & organizations'], ['enemies', 'Enemies'], ['backstory', 'Backstory']];
CB_RENDER.details = () => {
  const d = CB.build.details || {};
  return '<h3>Details</h3><div class="cb-dim">All optional — who they are, for the table.</div>'
    + '<label class="cb-f">Alignment<select class="cb-sel" data-cb-detail="alignment"><option value="">—</option>'
    +   CB_ALIGNMENTS.map(a => '<option' + (d.alignment === a ? ' selected' : '') + '>' + a + '</option>').join('') + '</select></label>'
    + '<div class="cb-detail-grid">' + CB_DETAIL_LINES.map(([k, l]) => '<label class="cb-f">' + l + '<input data-cb-detail="' + k + '" value="' + cbEsc(d[k] || '') + '" maxlength="40"></label>').join('') + '</div>'
    + CB_DETAIL_TEXT.map(([k, l]) => '<label class="cb-f">' + l + '<textarea data-cb-detail="' + k + '" rows="' + (k === 'backstory' ? 5 : 2) + '" maxlength="4000">' + cbEsc(d[k] || '') + '</textarea></label>'
      + cbCharacteristicsHtml(k)).join('');
};
// The background's own suggestions (a 2014 background's d8 of traits and d6s
// of ideals, bonds and flaws): pick one or roll. A 2024 background borrows
// the 2014 printing's tables, which the 2024 book dropped.
function cbCharacteristics(){
  const b = CB.build;
  const own = (sktBuildBackground(CB.R, b) || {}).characteristics;
  if (own) return own;
  if (CB.R.edition === '2024' && b.background){
    if (!CB.R14 && !CB.R14loading){ CB.R14loading = true; sktRulesLoad('2014').then(R => { if (CB){ CB.R14 = R; if (CB.step === 'details') cbRender(); } }).catch(() => {}); }
    const old = CB.R14 && sktRulesBackground(CB.R14, b.background);
    return old && old.characteristics || null;
  }
  return null;
}
function cbCharacteristicsHtml(k){
  if (!['personality', 'ideals', 'bonds', 'flaws'].includes(k)) return '';
  const list = (cbCharacteristics() || {})[k];
  if (!list || !list.length) return '';
  return '<div class="cb-suggest"><select class="cb-sel" data-cb-suggest="' + k + '"><option value="">Suggestions from ' + cbEsc(CB.build.background) + '…</option>'
    + list.map((t, i) => '<option value="' + i + '">' + (i + 1) + '. ' + cbEsc(t.length > 90 ? t.slice(0, 88) + '…' : t) + '</option>').join('') + '</select>'
    + '<button class="btn small" data-cb-suggestroll="' + k + '" title="Roll d' + list.length + '">🎲 d' + list.length + '</button></div>';
}
function cbAddCharacteristic(k, i){
  const list = (cbCharacteristics() || {})[k]; if (!list || !list[i]) return;
  cbSet(b => {
    b.details = Object.assign({}, b.details);
    const cur = String(b.details[k] || '').trim();
    b.details[k] = cur ? cur + '\n' + list[i] : list[i];
  });
}

CB_RENDER.review = () => {
  const rec = CB.rec, b = CB.build;
  const sh = rec.sheet;
  const feats = (sh.featureList || []).filter(f => !f.info);
  const mech = feats.filter(f => f.mech).length;
  const saves = SKT_ABS.map(k => '<div class="cb-sk' + (sh.saveProf.includes(k) ? ' prof1' : '') + '"><span>' + cbAbLabel(k) + '</span><b>' + sktSigned(sh.saves[k]) + '</b></div>').join('');
  const res = (rec.resources || []).filter(r => r.type === 'pool').map(r => cbEsc(r.name) + ' ' + r.max + (r.recharge === 'short' ? ' (short rest)' : r.recharge === 'short-one' ? ' (1 back on a short rest)' : '')).join(' · ');
  const all = cbTodo(), todo = all.filter(t => !t.soft && !t.rule), rules = all.filter(t => t.rule);
  return '<h3>Review</h3>'
    + (CB.convertFrom ? cbConvertNote() : '')
    + (rules.length ? '<div class="cb-warn">Against the rules: ' + cbEsc(rules.map(t => t.what).join('; ')) + '</div>' : '')
    + (todo.length ? '<div class="cb-warn">Still to choose: ' + cbEsc(todo.map(t => t.what).join(', ')) + '</div>' : '')
    + '<div class="cb-note cb-review-who">' + cbEsc([sh.size, (sh.details || {}).alignment, typeof rec.gold === 'number' ? rec.gold + ' gp' : ''].filter(Boolean).join(' · ')) + '</div>'
    + '<div class="cb-review">'
    + '<div><h4>Saving throws</h4><div class="cb-skilltable">' + saves + '</div></div>'
    + '<div><h4>Attacks</h4><div class="cb-attacks">' + sh.attacks.map(a => '<div class="cb-atk"><b>' + cbEsc(a.name) + '</b><span>' + cbEsc(a.atkBonus) + '</span><span>' + cbEsc(a.damage) + (a.versatile ? ' <i class="cb-dim">· ' + cbEsc(a.versatile) + ' two hands</i>' : '') + '</span></div>').join('') + '</div>'
    + (sh.attacksPerAction > 1 ? '<div class="cb-dim">' + sh.attacksPerAction + ' attacks per Attack action</div>' : '') + '</div>'
    + '</div>'
    + (res ? '<h4>Resources</h4><div class="cb-note">' + res + '</div>' : '')
    + (sh.spellSaveDc ? '<h4>Spellcasting</h4><div class="cb-note">DC ' + sh.spellSaveDc + ' · attack ' + cbEsc(sh.spellAtkBonus) + ' · ' + cbEsc((sh.spells || []).join(', ') || 'no spells chosen') + '</div>'
      + (sh.spellbook ? '<div class="cb-dim">Spellbook: ' + cbEsc(sh.spellbook.join(', ') || 'empty') + '</div>' : '') : '')
    + (sh.senses || (rec.resistances || []).length ? '<div class="cb-note">' + cbEsc([sh.senses, (rec.resistances || []).length ? 'Resistant to ' + rec.resistances.join(', ') : ''].filter(Boolean).join(' · ')) + '</div>' : '')
    + (sh.notes || []).map(n => '<div class="cb-dim">• ' + cbEsc(n) + '</div>').join('')
    + '<h4>Features <span class="cb-dim">' + mech + ' of ' + feats.length + ' applied to the sheet automatically</span></h4>'
    + feats.map(f => '<div class="cb-feat"><b>' + cbEsc(f.name) + '</b> <span class="cb-dim">' + cbEsc(f.from) + (f.level ? ' ' + f.level : '') + '</span> '
      + (f.mech ? '<span class="cb-badge" title="The sheet applies this one">applied</span>' : '<span class="cb-badge text" title="Shown as text; apply it at the table">text</span>')
      + cbFeatureText(f.text) + '</div>').join('');
};

// ── Events ───────────────────────────────────────────────────────────────────
function cbSet(fn){ fn(CB.build); if (CB.hpUp) cbApplyHpUp(CB.build); CB.scrollTop = (document.querySelector('#cb-root .cb-main') || {}).scrollTop; cbRender(); }
function cbToggle(list, v, max){
  const i = list.indexOf(v);
  if (i >= 0){ list.splice(i, 1); return; }
  if (max == null || list.length < max) list.push(v);
}

function cbOnClick(e){
  { const fi = e.target.closest && e.target.closest('[data-cb-featinfo]');
    if (fi){ e.preventDefault(); CB.featInfo = CB.featInfo === fi.dataset.cbFeatinfo ? null : fi.dataset.cbFeatinfo; return cbSet(() => {}); }
    const fc = e.target.closest && e.target.closest('[data-cb-featchange]');
    if (fc){ CB.featOpen = CB.featOpen || {}; CB.featOpen[fc.dataset.cbFeatchange] = true; return cbSet(() => {}); }
    const fd = e.target.closest && e.target.closest('[data-cb-featdone]');
    if (fd){ if (CB.featOpen) delete CB.featOpen[fd.dataset.cbFeatdone]; return cbSet(() => {}); } }
  if (!CB) return;
  const t = e.target.closest('button, [data-cb-step], summary[data-cb]'); if (!t) return;
  const d = t.dataset;
  if (d.cb === 'close') return cbAskClose();
  // The folded Campaign settings keep their state through a redraw.
  if (d.cb === 'settings'){ CB.settingsOpen = !t.parentElement.open; return; }
  // The start screen.
  if (d.cb === 'start-steps'){ CB.welcome = false; CB.step = 'basics'; cbRender(); return; }
  if (d.cb === 'start-quick'){ CB.welcome = 'quick'; cbRender(); return; }
  if (d.cb === 'start-back'){ CB.welcome = true; cbRender(); return; }
  if (d.cb === 'start-pdf'){ cbClose(); if (panelDefs.party && panelDefs.party._importPdf) panelDefs.party._importPdf(); return; }
  if (d.cbQcls){ CB.build.cls = d.cbQcls; cbRender(); return; }
  if (d.cb === 'drop-originfeat') return cbSet(b => { b.originFeat = ''; });
  if (d.cb === 'start-build'){ if (!CB.build.cls) return; CB.welcome = false; cbQuickBuild(); CB.step = 'review'; CB.scrollTop = 0; CB.entered = true; cbRender(); return; }
  if (d.cbStep){ CB.step = d.cbStep; CB.scrollTop = 0; CB.entered = true; cbRender(); return; }
  const vis = cbVisibleSteps(), at = vis.findIndex(s => s.id === CB.step);
  if (d.cb === 'next'){ CB.step = vis[Math.min(vis.length - 1, at + 1)].id; CB.scrollTop = 0; CB.entered = true; cbRender(); return; }
  if (d.cb === 'back'){ CB.step = vis[Math.max(0, at - 1)].id; CB.scrollTop = 0; CB.entered = true; cbRender(); return; }
  if (d.cb === 'save') return cbSave();
  if (d.cb === 'savesheet'){
    const done0 = CB.onDone;
    CB.onDone = (saved, idx) => { if (typeof done0 === 'function') done0(saved, idx); if (saved && typeof openCharSheet === 'function') openCharSheet(saved.id); };
    return cbSave();
  }
  if (d.cb === 'suggest') return cbSet(b => cbSuggestScores(b));
  if (d.cb === 'quick') return cbSet(() => cbQuickBuild());
  if (d.cb === 'upload'){
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.addEventListener('change', async ev => {
      const f = ev.target.files[0]; if (!f) return;
      try {
        const url = typeof showCropModal === 'function' ? await showCropModal(f, { size: 96, shape: 'circle', title: 'Crop the portrait' }) : await fileToIconDataUrl(f, 96);
        if (url && CB) cbSet(b => { b.icon = url; });
      } catch(err){ if (typeof showToast === 'function') showToast('Upload failed: ' + err.message); }
    });
    inp.click(); return;
  }
  if (d.cb === 'magic-add' || d.cb === 'magic-buy'){
    const e = cbGearFind(CB.magicQ); if (!e) return;
    const price = d.cb === 'magic-buy' ? cbGearPrice(e, e.kind === 'variant' ? sktMagicBases(CB.R, e) : null) : 0;
    if (price && sktBuildEquipment(CB.build, CB.R).gold * 100 < price){ if (typeof showToast === 'function') showToast('Not enough money for ' + e.name); return; }
    const it = e.kind === 'base' ? { name: e.name, base: e.base } : sktMagicMake(CB.R, e, CB.magicBase);
    if (!it) return;
    CB.magicQ = ''; CB.magicBase = '';
    return cbSet(b => { b.items = (b.items || []).concat([it]); if (price) b.equipment = Object.assign({}, b.equipment, { spent: ((b.equipment || {}).spent || 0) + price }); });
  }
  if (d.cbItemdel != null) return cbSet(b => { b.items = (b.items || []).filter((x, i) => i !== +d.cbItemdel); });
  if (d.cb === 'roll') return cbSet(b => {
    const r = () => { const d4 = [sktD(6), sktD(6), sktD(6), sktD(6)].sort((x, y) => y - x); return d4[0] + d4[1] + d4[2]; };
    b.abilities.rolled = [r(), r(), r(), r(), r(), r()].sort((x, y) => y - x);
    b.abilities.assign = {}; SKT_ABS.forEach((k, i) => { b.abilities.assign[k] = i; b.abilities.base[k] = b.abilities.rolled[i]; });
  });
  if (d.cbEd && d.cbEd !== CB.build.edition) return cbSwitchEdition(d.cbEd);
  if (d.cbIcon) return cbSet(b => { b.icon = d.cbIcon; });
  if (d.cbCls) return cbSet(b => {
    if (b.cls === d.cbCls) return;
    b.cls = d.cbCls; b.subclass = ''; b.skills = []; b.expertise = []; b.cantrips = []; b.spells = []; b.spellbook = [];
    cbFitLevels(b);
    if (b.toolPicks) delete b.toolPicks.class;
    b.optional = {}; b.masteries = []; b.equipment = { cls: 'A', bg: b.equipment.bg || 'A', picks: {} };
  });
  if (d.cbSub) return cbSet(b => { if (b.subclass !== d.cbSub) b.subclassPick = ''; b.subclass = d.cbSub; });
  if (d.cbMcsub){ const [i, s] = d.cbMcsub.split('||'); return cbSet(b => { if (b.multi[+i]){ if (b.multi[+i].subclass !== s) b.multi[+i].subclassPick = ''; b.multi[+i].subclass = s; } }); }
  if (d.cbMclvl){
    const [i, dlt] = d.cbMclvl.split(':').map(Number);
    return cbSet(b => {
      const m = b.multi[i]; if (!m) return;
      // "+" is disabled once the first class is down to one level.
      if (dlt > 0) m.level = (+m.level || 1) + 1;
      if (dlt < 0 && m.level > 1){ m.level -= 1; cbTrimNote(cbTrimToLevel(b)); }
    });
  }
  if (d.cbMcdel != null) return cbSet(b => { b.multi.splice(+d.cbMcdel, 1); });
  if (d.cbLvlto != null) return cbSet(b => {
    // Level up: which class the new level goes to. Undo the last choice,
    // then give it to this one (the first class takes it by default).
    b.multi = JSON.parse(JSON.stringify(CB.multi0 || []));
    if (d.cbLvlto !== 'first'){ const m = b.multi[+d.cbLvlto]; if (m) m.level = (+m.level || 1) + 1; }
    CB.lvlTo = d.cbLvlto;
    cbApplyHpUp(b);
  });
  if (d.cbSpecies) return cbSet(b => {
    if (b.species === d.cbSpecies) return;
    b.species = d.cbSpecies; b.subspecies = ''; b.speciesAsi = {}; b.speciesSkills = []; b.speciesChoice = {}; b.replSkills = [];
    if (b.toolPicks) delete b.toolPicks.species;
    b.originFeat = '';
  });
  if (d.cbSubspecies) return cbSet(b => { if ((b.subspecies || '') === (d.cbSubspecies === '-' ? '' : d.cbSubspecies)) return; b.subspecies = d.cbSubspecies === '-' ? '' : d.cbSubspecies; b.speciesAsi = {}; b.speciesSkills = []; b.originFeat = ''; delete b.speciesChoice.spells; });
  if (d.cbAncestry) return cbSet(b => { b.speciesChoice.ancestry = d.cbAncestry; });
  if (d.cbSpresist) return cbSet(b => { b.speciesChoice.resist = d.cbSpresist; });
  if (d.cbMcpick){ const [i, v] = d.cbMcpick.split('||'); return cbSet(b => { if (b.multi[+i]) b.multi[+i].subclassPick = v; }); }
  if (d.cbSubpick) return cbSet(b => { b.subclassPick = d.cbSubpick; });
  if (d.cbLineage) return cbSet(b => { if (b.speciesChoice.lineage !== d.cbLineage) delete b.speciesChoice.spells; b.speciesChoice.lineage = d.cbLineage; });
  if (d.cbSize) return cbSet(b => { b.size = d.cbSize; });
  if (d.cbSrcall) return cbSet(b => { if (d.cbSrcall === '1') delete b.books; else b.books = []; });
  if (d.cbSpinfo != null){ e.preventDefault(); const same = CB.spInfo === d.cbSpinfo && CB.spInfoIn === (d.cbSpin || ''); CB.spInfo = same ? '' : (d.cbSpinfo || ''); CB.spInfoIn = d.cbSpin || ''; return cbRender(); }
  if (d.cbClsgold){
    const g = sktClassGold(sktRulesClass(CB.R, CB.build.cls)); if (!g) return;
    const roll = () => { let t = 0; for (let k = 0; k < g.n; k++) t += sktD(g.d); return t * g.mult; };
    return cbSet(b => {
      b.equipment = Object.assign({}, b.equipment);
      if (d.cbClsgold === 'kit') delete b.equipment.clsGold;
      else if (d.cbClsgold === 'gold') b.equipment.clsGold = g.avg;
      else if (d.cbClsgold === 'roll') b.equipment.clsGold = roll();
      else if (d.cbClsgold === 'avg') b.equipment.clsGold = g.avg;
    });
  }
  if (d.cbSuggestroll){ const list = (cbCharacteristics() || {})[d.cbSuggestroll] || []; if (list.length) cbAddCharacteristic(d.cbSuggestroll, sktD(list.length) - 1); return; }
  if (d.cbSpmode) return cbSet(b => { if ((b.speciesChoice.asiMode || '21') !== d.cbSpmode){ b.speciesChoice.asiMode = d.cbSpmode; b.speciesAsi = {}; } });
  if (d.cbBg) return cbSet(b => { if (b.background !== d.cbBg){ b.background = d.cbBg; b.bgAsi = {}; b.bgSkills = []; b.replSkills = []; } });
  if ('cbXfeatdel' in d) return cbSet(b => { b.extraFeats = (b.extraFeats || []).filter((x, i) => i !== +d.cbXfeatdel); });
  if (d.cbBgmode) return cbSet(b => {
    b.bgAsiMode = d.cbBgmode; b.bgAsi = {};
    if (d.cbBgmode === '111'){
      const bg = sktBuildBackground(CB.R, b);
      const from = bg && bg.ability && bg.ability[0] && bg.ability[0].choose && bg.ability[0].choose.weighted ? bg.ability[0].choose.weighted.from : [];
      from.forEach(k => { b.bgAsi[k] = 1; });
    }
  });
  if (d.cbMethod) return cbSet(b => {
    b.abilities.method = d.cbMethod;
    if (d.cbMethod === 'array'){ b.abilities.assign = {}; SKT_ABS.forEach((k, i) => { b.abilities.assign[k] = i; b.abilities.base[k] = SKT_STANDARD_ARRAY[i]; }); }
    if (d.cbMethod === 'pointbuy') SKT_ABS.forEach(k => { b.abilities.base[k] = 8; });
  });
  if (d.cbPb) return cbSet(b => {
    const [k, n] = d.cbPb.split(':'); const v = Math.max(8, Math.min(15, b.abilities.base[k] + +n));
    const spent = SKT_ABS.reduce((s, x) => s + SKT_POINT_BUY[x === k ? v : b.abilities.base[x]], 0);
    if (spent <= 27) b.abilities.base[k] = v;
  });
  if (d.cbHpup) return cbSet(b => { CB.hpUp.how = d.cbHpup; CB.hpUp.typed = false; if (d.cbHpup === 'rolled') CB.hpUp.roll = sktD(cbLevelHd()); cbApplyHpUp(b); });
  if (d.cbHp) return cbSet(b => { b.hp = b.hp || { rolls: {} }; if (d.cbHp === 'manual' && !b.hp.manual) b.hp.manual = CB.rec.hpMax; b.hp.method = d.cbHp; b.hp.rolls = b.hp.rolls || {}; });
  if (d.cbHpdice) return cbSet(b => {
    // "wizard@2" rolls a wizard's die; a plain level the first class's.
    const at = String(d.cbHpdice).split('@'), cls = at.length > 1 ? (CB.R.classes.find(c => c.key === at[0]) || sktRulesClass(CB.R, b.cls)) : sktRulesClass(CB.R, b.cls);
    b.hp.rolls[d.cbHpdice] = sktD(cls.hd);
  });
  if (d.cbFchoice) return cbSet(b => {
    const [feat, val] = d.cbFchoice.split('||');
    b.featureChoices = b.featureChoices || {};
    b.featureChoices[feat] = val;
  });
  if (d.cbAsitype) return cbSet(b => {
    const [l, type] = d.cbAsitype.split(':');
    b.asi[l] = type === 'asi' ? { type: 'asi', inc: {} } : { type: 'feat', feat: '' };
  });
}

function cbOnChange(e){
  // The level, once it's been set (not while it's typed: "12" passes through 1).
  if (e.target.dataset && e.target.dataset.cbIn === 'level' && CB && CB.mode !== 'levelup'){
    const n = Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1));
    const from = CB.levelFrom != null ? CB.levelFrom : CB.build.level; CB.levelFrom = null;
    return cbSet(b => { b.level = n; const hp = cbManualHpToLevel(b, from); cbTrimNote(cbTrimToLevel(b), hp); });
  }
  // A feat picked from a list: the list folds to that feat's card.
  { const fl = e.target.closest && e.target.closest('[data-cb-featlist]'); if (fl && CB.featOpen) delete CB.featOpen[fl.dataset.cbFeatlist]; }
  // (and what the last species gave: a quick build's Human, changed to a
  // Goblin and built again, kept its Versatile feat)
  if (CB && e.target && 'cbQsp' in e.target.dataset){ const b = CB.build; if (b.species === e.target.value) return; b.species = e.target.value; b.subspecies = ''; b.speciesAsi = {}; b.speciesSkills = []; b.speciesChoice = {}; b.originFeat = ''; return; }
  if (CB && e.target && 'cbQbg' in e.target.dataset){ CB.build.background = e.target.value; return; }
  if (!CB) return;
  const t = e.target, d = t.dataset;
  const v = t.value;
  const list = (key, max) => cbSet(b => { b[key] = b[key] || []; cbToggle(b[key], Object.values(d)[0], max); });
  if ('cbAllbooks' in d) return cbSet(b => { b.allBooks = t.checked; });
  if ('cbWith2024' in d){ cbSet(b => { if (t.checked) b.with2024 = true; else delete b.with2024; }); if (t.checked) cbLoad2024(); return; }
  if ('cbLegacy' in d) return cbSet(b => { b.legacy = t.checked; });
  if (d.cbSrccat && d.cbSrccat !== 'core') return cbSet(b => { b.sources = Object.assign(sktSources(b), { [d.cbSrccat]: t.checked }); delete b.allBooks; delete b.legacy; });
  if ('cbHpmanual' in d) return cbSet(b => { if (CB.hpUp) CB.hpUp.typed = true; b.hp = Object.assign({}, b.hp, { manual: Math.max(1, parseInt(v, 10) || 1) }); });
  if ('cbHpupdie' in d && CB.hpUp) return cbSet(b => { CB.hpUp.how = 'rolled'; CB.hpUp.typed = false; CB.hpUp.roll = Math.max(1, Math.min(cbLevelHd(), parseInt(v, 10) || 1)); cbApplyHpUp(b); });
  if (d.cbCbg && d.cbCbg !== 'name') return cbSet(b => { b.customBg = Object.assign({}, b.customBg, { [d.cbCbg]: d.cbCbg === 'languages' ? +v : v });
    if (d.cbCbg === 'languages') b.customBg.tools = (b.customBg.tools || []).slice(0, 2 - (+v || 0)); });
  if (d.cbCbgskill) return cbSet(b => { b.customBg = Object.assign({}, b.customBg); b.customBg.skills = (b.customBg.skills || []).slice(); cbToggle(b.customBg.skills, d.cbCbgskill, 2); });
  if ('cbXfeatadd' in d){ if (!v) return; return cbSet(b => { b.extraFeats = (b.extraFeats || []).concat([v]); }); }
  if (d.cbBgadab) return cbSet(b => { b.bgAdapt = Object.assign({}, b.bgAdapt); b.bgAdapt.abilities = (b.bgAdapt.abilities || []).slice(); cbToggle(b.bgAdapt.abilities, d.cbBgadab, 3); b.bgAsi = {}; });
  if (d.cbBgadfeat) return cbSet(b => { b.bgAdapt = Object.assign({}, b.bgAdapt, { feat: v }); });
  if (d.cbCbgab) return cbSet(b => { b.customBg = Object.assign({}, b.customBg); b.customBg.abilities = (b.customBg.abilities || []).slice(); cbToggle(b.customBg.abilities, d.cbCbgab, 3); b.bgAsi = {}; });
  if (d.cbCbgtool){ const c = CB.build.customBg || {}; const max = CB.R.edition === '2024' ? 1 : 2 - (+c.languages || 0);
    return cbSet(b => { b.customBg = Object.assign({}, b.customBg); b.customBg.tools = (b.customBg.tools || []).slice(); cbToggle(b.customBg.tools, d.cbCbgtool, max); }); }
  if (d.cbSrc){
    const all = sktOtherBooks(CB.R).map(x => x.source);
    return cbSet(b => {
      const cur = Array.isArray(b.books) ? b.books.slice() : all.slice();
      const at = cur.indexOf(d.cbSrc);
      if (t.checked && at < 0) cur.push(d.cbSrc);
      if (!t.checked && at >= 0) cur.splice(at, 1);
      if (all.every(x => cur.includes(x))) delete b.books; else b.books = cur;
    });
  }
  if ('cbClsgoldv' in d) return cbSet(b => { b.equipment = Object.assign({}, b.equipment, { clsGold: Math.max(0, parseInt(v, 10) || 0) }); });
  if ('cbQualified' in d) return cbSet(b => { b.showAllFeats = !t.checked; });
  if ('cbCustomorigin' in d) return cbSet(b => { b.speciesChoice = Object.assign({}, b.speciesChoice, { customOrigin: t.checked }); b.speciesAsi = {}; });
  if ('cbOptfeat' in d) return cbSet(b => { b.optionalFeatures = t.checked; });
  if ('cbAdvance' in d) return cbSet(b => { b.advancement = v; });
  if ('cbSpschool' in d){ CB.spSchool = v; return cbRender(); }
  if ('cbSpritual' in d){ CB.spRitual = t.checked; return cbRender(); }
  if ('cbSpconc' in d){ CB.spConc = t.checked; return cbRender(); }
  if ('cbMcadd' in d){
    if (!v) return;
    // Multiclassing's ability scores are a requirement, not advice: the new
    // class's and every class the character has.
    { const b0 = CB.build, ab = sktBuildAbilities(b0, CB.R);
      const need = [v].concat(sktClassLevels(b0, CB.R).map(q => q.cls)).filter(n => !sktMulticlassOk(CB.R, n, ab));
      if (need.length){ if (typeof showToast === 'function') showToast(v + ' needs ' + [...new Set(need)].map(n => sktMulticlassNeedText(CB.R, n)).join('; ') + ' to multiclass', { alert: true }); return cbSet(() => {}); } }
    return cbSet(b => {
      if (sktClassLevels(b, CB.R)[0].level <= 1) return;
      b.multi = (b.multi || []).concat([{ cls: v, subclass: '', level: 1, skills: [], cantrips: [], spells: [], spellbook: [] }]);
    });
  }
  if (d.cbMcskill){
    const [i, k] = d.cbMcskill.split('||');
    const c2 = sktRulesClass(CB.R, (CB.build.multi[+i] || {}).cls);
    const sk = _sktSkillChoice(((c2 && c2.multiclassing || {}).proficienciesGained || {}).skills);
    return cbSet(b => { const m = b.multi[+i]; if (!m) return; m.skills = m.skills || []; cbToggle(m.skills, k, sk.count); });
  }
  if (d.cbMcspell){
    // Another class's cantrips, spells and spellbook: "i|kind|name".
    const [i, kind, name] = d.cbMcspell.split('|');
    const x = (sktBuildSpellcasting(CB.build, CB.R, sktBuildAbilities(CB.build, CB.R)).classes || []).find(c => c.entry === CB.build.multi[+i]);
    if (!x) return;
    return cbSet(b => {
      const m = b.multi[+i]; m[kind] = m[kind] || [];
      const max = kind === 'cantrips' ? x.sc.cantrips : kind === 'spellbook' ? x.sc.spellbook : (x.sc.prepared || x.sc.known);
      cbToggle(m[kind], name, kind === 'spells' && max != null ? max + m.spells.length - sktPickedSpells(b, CB.R, m.spells).length : max);
      if (kind === 'spellbook') m.spells = (m.spells || []).filter(n => m.spellbook.includes(n));
    });
  }
  if ('cbMagicq' in d){ CB.magicQ = v; CB.magicBase = ''; cbRender(); const q = document.querySelector('#cb-root [data-cb-magicq]'); if (q && !cbGearFind(v)) q.focus(); return; }
  if ('cbMagicbase' in d){ CB.magicBase = v; cbRender(); return; }
  if (d.cbAttune != null){
    const i = +d.cbAttune;
    return cbSet(b => {
      const m = b.items[i]; if (!m) return;
      const n = b.items.filter(x => x.reqAttune && x.attuned).length;
      if (m.attuned) m.attuned = false; else if (n < 3) m.attuned = true;
    });
  }
  if (d.cbSkill){ const cls = sktRulesClass(CB.R, CB.build.cls); return cbSet(b => cbToggle(b.skills, d.cbSkill, cls.skillChoice.count)); }
  if (d.cbExpert) return cbSet(b => cbToggle(b.expertise, d.cbExpert, cbExpertiseCount()));
  if (d.cbReplskill) return cbSet(b => { b.replSkills = (b.replSkills || []).slice(); cbToggle(b.replSkills, d.cbReplskill, cbDupSkills().length); });
  if (d.cbLang) return cbSet(b => cbToggle(b.languages, d.cbLang, cbLanguageCount()));
  if (d.cbTool){
    const [key, tool] = d.cbTool.split('||');
    const c = sktToolChoices(CB.build, CB.R).find(x => x.key === key); if (!c) return;
    return cbSet(b => { b.toolPicks = Object.assign({}, b.toolPicks); b.toolPicks[key] = (b.toolPicks[key] || []).slice(); cbToggle(b.toolPicks[key], tool, c.count); });
  }
  if (d.cbProfpick){
    const [feature, kind, k] = d.cbProfpick.split('||');
    const c = sktProfChoices(CB.build, CB.R).find(x => x.feature === feature && x.kind === kind);
    return cbSet(b => { b.profPicks = Object.assign({}, b.profPicks); const p = b.profPicks[feature] = Object.assign({}, b.profPicks[feature]); p[kind] = (p[kind] || []).slice(); cbToggle(p[kind], k, c ? c.count : 1); });
  }
  if (d.cbWizpick){
    const i = d.cbWizpick.indexOf('|'), lv = +d.cbWizpick.slice(0, i), n = d.cbWizpick.slice(i + 1);
    const x = sktFeatureSpellPicks(CB.build, CB.R).find(y => y.level === lv);
    return cbSet(b => {
      b.featureSpells = Object.assign({}, b.featureSpells);
      const all = (b.featureSpells[x.feature] || []).filter(m => (sktRulesSpell(CB.R, m) || {}).level !== lv);
      const mine = (b.featureSpells[x.feature] || []).filter(m => (sktRulesSpell(CB.R, m) || {}).level === lv);
      cbToggle(mine, n, x.count);
      b.featureSpells[x.feature] = all.concat(mine);
    });
  }
  if (d.cbSecret){
    const ms = sktMagicalSecrets(CB.build, CB.R);
    return cbSet(b => { b.secrets = (b.secrets || []).slice(); cbToggle(b.secrets, d.cbSecret, ms ? ms.count : 2); });
  }
  if (d.cbArcanum){
    const i = d.cbArcanum.indexOf('|'), lv = d.cbArcanum.slice(0, i), n = d.cbArcanum.slice(i + 1);
    return cbSet(b => { b.arcanum = Object.assign({}, b.arcanum); if (b.arcanum[lv] === n) delete b.arcanum[lv]; else b.arcanum[lv] = n; });
  }
  if (d.cbSpskill){
    const sp = sktRulesSpecies(CB.R, CB.build.species), sub = sp && sktSpeciesSub(sp, CB.build);
    const ch = cbSpeciesSkillChoice(sp, sub);
    return cbSet(b => cbToggle(b.speciesSkills, d.cbSpskill, ch ? ch.count : 1));
  }
  if (d.cbSpasi){
    const sp = sktRulesSpecies(CB.R, CB.build.species), sub = sp && sktSpeciesSub(sp, CB.build);
    const ch = sktSpeciesAsiChoice(sp, sub, CB.build);
    const count = ch.flex ? 3 : ch.count, amount = ch.flex ? 1 : ch.amount;
    return cbSet(b => {
      if (b.speciesAsi[d.cbSpasi]) delete b.speciesAsi[d.cbSpasi];
      else if (Object.keys(b.speciesAsi).length < count) b.speciesAsi[d.cbSpasi] = amount;
    });
  }
  if (d.cbSpflex){
    const amt = +d.cbSpflex;
    return cbSet(b => {
      const inc = {};
      Object.keys(b.speciesAsi || {}).forEach(k => { if (b.speciesAsi[k] !== amt) inc[k] = b.speciesAsi[k]; });
      if (v) inc[v] = amt;
      b.speciesAsi = inc;
    });
  }
  if (d.cbCantrip){ const sc = sktBuildSpellcasting(CB.build, CB.R, sktBuildAbilities(CB.build, CB.R)); return cbSet(b => cbToggle(b.cantrips, d.cbCantrip, sc.cantrips)); }
  if (d.cbSpell){
    const sc = sktBuildSpellcasting(CB.build, CB.R, sktBuildAbilities(CB.build, CB.R));
    return cbSet(b => { const want = sc.prepared || sc.known; cbToggle(b.spells, d.cbSpell, want == null ? null : want + (b.spells || []).length - sktPickedSpells(b, CB.R, b.spells).length); });
  }
  if (d.cbMastery) return cbSet(b => cbToggle(b.masteries, d.cbMastery, cbMasteryCount()));
  if (d.cbBook){
    const sc = sktBuildSpellcasting(CB.build, CB.R, sktBuildAbilities(CB.build, CB.R));
    return cbSet(b => {
      if (!b.spellbook || !b.spellbook.length) b.spellbook = (b.spells || []).slice();
      cbToggle(b.spellbook, d.cbBook, sc.spellbook);
      b.spells = (b.spells || []).filter(n => b.spellbook.includes(n));   // prepared only from the book
    });
  }
  if (d.cbFspell){
    const [feat, name] = d.cbFspell.split('||');
    const g = feat === '@species' ? sktSpeciesSpellGrant(CB.R, CB.build) : sktFeatSpells(CB.build, CB.R).find(x => x.feat === feat);
    const c = g && g.choices.find(x => x.options.includes(name));
    return cbSet(b => {
      const fc = feat === '@species' ? b.speciesChoice : (b.featChoices[feat] = Object.assign({}, b.featChoices[feat]));
      fc.spells = (fc.spells || []).slice();
      const i = fc.spells.indexOf(name);
      if (i >= 0) fc.spells.splice(i, 1);
      else if (c && c.picked.length < c.count) fc.spells.push(name);
    });
  }
  if (d.cbFslist) return cbSet(b => { b.featChoices[d.cbFslist] = Object.assign({}, b.featChoices[d.cbFslist], { spellList: v, spells: [] }); });
  if (d.cbFsab === '@species') return cbSet(b => { b.speciesChoice.spellAbility = v; });
  if (d.cbFsab) return cbSet(b => { b.featChoices[d.cbFsab] = Object.assign({}, b.featChoices[d.cbFsab], { spellAbility: v }); });
  if (d.cbDetail === 'alignment') return cbSet(b => { b.details = Object.assign({}, b.details, { alignment: v }); });
  if (d.cbSuggest){ if (v !== '') cbAddCharacteristic(d.cbSuggest, +v); return; }
  const optKey = Object.keys(d).find(k => /^cbOpt/.test(k));
  if (optKey){
    const o = sktOptionalChoices(CB.build, CB.R).find(x => 'cbOpt' + cbSlug(x.name).replace(/-(\w)/g, (_, c) => c.toUpperCase()).replace(/^\w/, c => c.toUpperCase()) === optKey);
    if (o) return cbSet(b => { b.optional[o.name] = b.optional[o.name] || []; cbToggle(b.optional[o.name], d[optKey], o.count); });
  }
  if ('cbOriginfeat' in d) return cbSet(b => { b.originFeat = v; });
  if ('cbBgfeat' in d) return cbSet(b => { b.bgFeat = +v || 0; });
  if (d.cbBg2 !== undefined || d.cbBg1 !== undefined){
    return cbSet(b => {
      const keep = {};
      const two = d.cbBg2 !== undefined ? v : Object.keys(b.bgAsi).find(k => b.bgAsi[k] === 2);
      const one = d.cbBg1 !== undefined ? v : Object.keys(b.bgAsi).find(k => b.bgAsi[k] === 1);
      if (two) keep[two] = 2; if (one && one !== two) keep[one] = 1;
      b.bgAsi = keep;
    });
  }
  if (d.cbAssign){
    return cbSet(b => {
      const pool = b.abilities.method === 'array' ? SKT_STANDARD_ARRAY : (b.abilities.rolled || []);
      const a = b.abilities.assign = b.abilities.assign || {};
      const want = +v, k = d.cbAssign;
      // Each value is used once: swap with whoever had it.
      const other = SKT_ABS.find(x => x !== k && a[x] === want);
      if (other != null) a[other] = a[k];
      a[k] = want;
      SKT_ABS.forEach(x => { if (a[x] != null) b.abilities.base[x] = pool[a[x]]; });
    });
  }
  if (d.cbScore) return cbSet(b => { b.abilities.base[d.cbScore] = Math.max(3, Math.min(20, parseInt(v, 10) || 10)); });
  if (d.cbHproll) return cbSet(b => { b.hp.rolls[d.cbHproll] = parseInt(v, 10) || ''; });
  if (d.cbAsiab){
    return cbSet(b => {
      const [l, slot] = d.cbAsiab.split(':');
      const p = b.asi[l] = b.asi[l] && b.asi[l].type === 'asi' ? b.asi[l] : { type: 'asi', inc: {} };
      const picks = [];
      Object.keys(p.inc).forEach(k => { for (let n = 0; n < p.inc[k]; n++) picks.push(k); });
      picks[+slot] = v || undefined;
      p.inc = {};
      picks.filter(Boolean).forEach(k => { p.inc[k] = (p.inc[k] || 0) + 1; });
    });
  }
  if (d.cbAsifeat) return cbSet(b => { b.asi[d.cbAsifeat] = /^Ability Score Improvement$/i.test(v) ? { type: 'asi', inc: {} } : { type: 'feat', feat: v }; });
  if (d.cbFeatab){
    const [name, amount] = d.cbFeatab.split(':');
    return cbSet(b => { b.featChoices[name] = Object.assign({}, b.featChoices[name], { inc: v ? { [v]: +amount || 1 } : {} }); });
  }
  if (d.cbFeatsave) return cbSet(b => { b.featChoices[d.cbFeatsave] = Object.assign({}, b.featChoices[d.cbFeatsave], { save: v }); });
  if (d.cbFc){
    const [feat, kind, val] = d.cbFc.split('||');
    const c = sktFeatChoices(CB.R, CB.build, feat, CB.rec).choices.find(x => x.kind === kind); if (!c) return;
    return cbSet(b => {
      const ch = b.featChoices[feat] = Object.assign({}, b.featChoices[feat]);
      if (kind === 'skillsTools'){
        const k = val.startsWith('s:') ? 'skills' : 'tools', v2 = val.slice(2);
        ch[k] = (ch[k] || []).slice();
        const at = ch[k].indexOf(v2);
        if (at >= 0) ch[k].splice(at, 1);
        else if ((ch.skills || []).length + (ch.tools || []).length < c.count) ch[k].push(v2);
      } else { ch[kind] = (ch[kind] || []).slice(); cbToggle(ch[kind], val, c.count); }
    });
  }
  if (d.cbEq){
    const [kind, i, letter] = d.cbEq.split(':');
    return cbSet(b => {
      if (CB.R.edition === '2024') b.equipment[kind] = letter;
      else { const k = kind + 'Blocks'; b.equipment[k] = b.equipment[k] || []; b.equipment[k][+i] = letter; }
    });
  }
  if (d.cbEqpick) return cbSet(b => { b.equipment.picks = b.equipment.picks || {}; b.equipment.picks[d.cbEqpick] = v; });
}

// Typing in the name or level box: update without a full re-render, so the
// field keeps focus and the caret stays where it is.
function cbOnInput(e){
  // Searching a feat list filters it in place, so the box keeps its focus.
  if (e.target.dataset && e.target.dataset.cbFeatq != null){
    const k = e.target.dataset.cbFeatq, v = e.target.value.toLowerCase();
    (CB.featQ = CB.featQ || {})[k] = e.target.value;
    const box = e.target.closest('.cb-featpick'); if (!box) return;
    let any = false;
    box.querySelectorAll('.cb-featrow[data-find]').forEach(r => { const show = !v || !r.dataset.find || r.dataset.find.includes(v); r.hidden = !show; if (show && r.dataset.find) any = true; });
    const none = box.querySelector('.cb-featnone'); if (none) none.hidden = any;
    return;
  }
  if (!CB) return;
  const t = e.target, d = t.dataset;
  // Search a long list as you type: cards that don't match step aside, and
  // the other books open so a match there shows.
  if ('cbFind' in d){
    const q = t.value.trim().toLowerCase(), main = t.closest('.cb-main');
    (main ? main.querySelectorAll('.cb-cards .cb-card') : []).forEach(c => { c.style.display = !q || c.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    if (q && main) main.querySelectorAll('details.cb-more').forEach(x => { x.open = true; });
    return;
  }
  if (d.cbIn === 'name'){ CB.build.name = t.value; cbRefreshSide(); return; }
  if (d.cbCbg === 'name'){ CB.build.customBg = Object.assign({}, CB.build.customBg, { name: t.value }); return; }
  if ('cbSpq' in d){
    // Filter as you type, keeping the caret in the box.
    CB.spQ = t.value; clearTimeout(CB._spT);
    CB._spT = setTimeout(() => {
      if (!CB) return; const at = t.selectionStart; cbRender();
      const q = document.querySelector('#cb-root [data-cb-spq]'); if (q){ q.focus(); try { q.setSelectionRange(at, at); } catch(_){} }
    }, 200);
    return;
  }
  if ('cbMagicq' in d){ CB.magicQ = t.value; return; }
  // Details: typed, not chosen — no re-render, so the box keeps the caret.
  if (d.cbDetail && d.cbDetail !== 'alignment'){ CB.build.details = Object.assign({}, CB.build.details, { [d.cbDetail]: t.value }); return; }
  if (d.cbIn === 'level'){
    const n = Math.max(1, Math.min(20, parseInt(t.value, 10) || 1));
    // (the level it was, for the change that follows: Hit points entered by hand)
    if (CB.levelFrom == null) CB.levelFrom = CB.build.level;
    CB.build.level = n; cbFitLevels(CB.build); cbRefreshSide(); cbRefreshSteps();
  }
}
function cbRefreshSide(){
  const side = document.querySelector('#cb-root .cb-side'); if (!side || !CB || !CB.R) return;
  CB.rec = sktComputeCharacter(CB.build, CB.R, CB.idx != null ? state.party[CB.idx] : null);
  side.innerHTML = cbSide(CB.rec);
}
function cbRefreshSteps(){
  const nav = document.querySelector('#cb-root .cb-steps'); if (!nav) return;
  const tmp = document.createElement('div'); tmp.innerHTML = cbShell('', '');
  const fresh = tmp.querySelector('.cb-steps'); if (fresh) nav.innerHTML = fresh.innerHTML;
}

async function cbSwitchEdition(ed){
  const keep = { name: CB.build.name, level: CB.build.level, icon: CB.build.icon,
                 allBooks: !!CB.build.allBooks, items: (CB.build.items || []).slice(), ...(CB.build.with2024 ? { with2024: true } : {}) };
  if (ed === '2024') keep.sources = Object.assign({}, SKT_ALL_SOURCES);
  CB.build = Object.assign(sktBlankBuild(ed), keep);
  if (state.settings){ state.settings.builderEdition = ed; save(); }
  await cbLoad(ed);
  // Rebuilding an imported character: the choices come from its sheet again,
  // in the other book, rather than being cleared.
  const from = CB && CB.convertFrom && state.party.find(p => p.id === CB.convertFrom);
  if (from && CB.R && !CB.error){
    CB.build = sktBlankBuild(ed);
    try { cbFromImported(from); } catch(e){ CB.error = 'Couldn\u2019t read ' + from.name + '\u2019s sheet into the builder (' + e.message + ').'; }
    cbRender();
  }
}

// ── Saving ───────────────────────────────────────────────────────────────────
function cbSave(){
  if (!CB || !CB.R) return;
  const all = cbTodo(), todo = all.filter(t => !t.soft && !t.rule), rules = all.filter(t => t.rule);
  const go = () => {
    const prior = CB.idx != null ? state.party[CB.idx] : null;
    const rec = sktComputeCharacter(CB.build, CB.R, prior);
    const label = CB.convertFrom ? 'Rebuilt ' + rec.name + ' in the character builder' : CB.mode === 'create' ? 'Created ' + rec.name : CB.mode === 'levelup' ? rec.name + ' is now level ' + rec.level : 'Saved ' + rec.name;
    let idx = CB.idx;
    const apply = () => {
      if (prior){
        // Keep everything the builder does not own: conditions, notes,
        // death saves, a portrait, which combatant it is.
        state.party[idx] = Object.assign({}, prior, rec, { id: prior.id, portrait: prior.portrait });
        // A level the DM gave (levelTo) is used up once the character has it.
        if (+state.party[idx].levelTo <= (rec.level || 1)) delete state.party[idx].levelTo;
        // Rebuilt from an import: its gear is in the build now, and the PDF's
        // AC breakdown and inventory bookkeeping mean nothing to a built one.
        if (CB.convertFrom){ ['inventory', 'acGear', 'invResist'].forEach(k => { delete state.party[idx][k]; }); }
      } else {
        rec.id = (typeof uid === 'function') ? uid() : 'pc_' + Date.now().toString(36);
        state.party.push(rec); idx = state.party.length - 1;
      }
      save();
    };
    if (typeof sktUndoable === 'function') sktUndoable(label, apply); else apply();
    if (typeof syncPartyToCombat === 'function') { try { syncPartyToCombat(idx); } catch(e){} }
    try { panelDefs.party && panelDefs.party._render && panelDefs.party._render(); } catch(e){}
    const done = CB.onDone; const saved = state.party[idx];
    cbClose();
    if (typeof done === 'function') done(saved, idx);
  };
  if ((todo.length || rules.length) && typeof showConfirm === 'function'){
    showConfirm((rules.length ? 'Against the rules: ' + rules.map(t => t.what).join('; ') + '. ' : '')
                + (todo.length ? 'Still to choose: ' + todo.map(t => t.what).join(', ') + '. ' : '')
                + 'Save anyway?' + (rules.length ? ' (Only if your DM allows it.)' : ' You can finish it later from the party card.'),
                { title: rules.length ? 'Against the rules' : 'Not finished', confirmLabel: 'Save anyway' }).then(ok => { if (ok) go(); });
  } else go();
}
