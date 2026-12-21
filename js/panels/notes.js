// ============================================================
// SESSION NOTES PANEL
// ============================================================
// Two-pane file-tree + editor. Items are folders or files with a `parent`
// reference; the tree is built each render. Files contain markdown plus
// per-line author IDs (for collaborative coloring).

function _notesHydrate(){
  // v2 shape: { items:[{id,type,name,parent,expanded?,content?,lineAuthors?}], authors, selectedId }
  try {
    const raw = localStorage.getItem('skt-notes-v2');
    if (raw) {
      const d = JSON.parse(raw);
      if (Array.isArray(d.items)) return {
        items: d.items,
        authors: d.authors || {},
        selectedId: d.selectedId || (d.items.find(i => i.type==='file')?.id || null),
      };
      // Stored value exists but is malformed — keep a backup so the user can
      // recover by hand if the auto-default below isn't what they wanted.
      try { localStorage.setItem('skt-notes-v2-corrupt-backup', raw); } catch(e2){}
      console.warn('[notes] skt-notes-v2 parsed but had no items array; keeping a corrupt-backup copy and resetting to default.');
    }
  } catch(e){
    try {
      const raw = localStorage.getItem('skt-notes-v2');
      if (raw) localStorage.setItem('skt-notes-v2-corrupt-backup', raw);
    } catch(e2){}
    console.warn('[notes] Failed to parse skt-notes-v2 — original value preserved under skt-notes-v2-corrupt-backup. Error:', e);
  }
  // Migrate from v1 (pages array)
  try {
    const v1 = localStorage.getItem('skt-notes-v1');
    if (v1) {
      const old = JSON.parse(v1);
      const pages = Array.isArray(old) ? old : (old.pages || []);
      const authors = (Array.isArray(old) ? {} : (old.authors || {}));
      const folderId = 'f_'+uid();
      const items = [{id:folderId, type:'folder', name:'Sessions', parent:null, expanded:true}];
      pages.forEach((p,i) => {
        items.push({
          id: p.id || ('n_'+uid()),
          type:'file',
          name: (p.title || 'Page '+(i+1)),
          parent: folderId,
          content: p.content || '',
          lineAuthors: p.lineAuthors || [],
        });
      });
      return { items, authors, selectedId: items.find(i => i.type==='file')?.id || null };
    }
  } catch(e){}
  // Brand-new install: one folder + one starter file
  const folderId = 'f_'+uid();
  const fileId = 'n_'+uid();
  return {
    items: [
      {id:folderId, type:'folder', name:'Sessions', parent:null, expanded:true},
      {id:fileId, type:'file', name:'Session 1', parent:folderId,
       content:'# Session 1\n\nWrite your notes here. Markdown is rendered live.\n\n---\n\n## What happened\n\n- \n\n## NPCs met\n\n- \n\n## Loot found\n\n- ',
       lineAuthors:[]},
    ],
    authors: {},
    selectedId: fileId,
  };
}

function _notesUpdateLineAuthors(oldContent, oldAuthors, newContent, myId){
  const oldLines=(oldContent||'').split('\n');
  const newLines=(newContent||'').split('\n');
  oldAuthors = oldAuthors || [];
  // Build, per distinct line TEXT, an ordered QUEUE of the authors that owned
  // each occurrence. Consuming from the queue (rather than always reading the
  // single first match) preserves per-occurrence authorship for duplicate
  // lines — blank lines in particular are everywhere, and the old first-match
  // map collapsed all of them onto the first blank line's author.
  const queues=new Map();
  oldLines.forEach((line,i)=>{
    let q=queues.get(line); if(!q){ q=[]; queues.set(line,q); }
    q.push(oldAuthors[i]);
  });
  return newLines.map(line => {
    const q=queues.get(line);
    if (q && q.length){
      const prior=q.shift();
      return prior!=null ? prior : myId;
    }
    return myId; // genuinely new (or surplus duplicate) line → current author
  });
}

// `num`: the number this line's list item shows, when the render counts a
// run of them ("1. " on every line, as the toolbar types it, reads 1, 2, 3).
function _notesMdLine(line, num){
  let h = line.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  let block=null;
  // (#### to ######, as Obsidian writes them: the DM's "##### PLOT
  // OVERVIEW" showed its hashes)
  if(/^#{4,6} (.+)$/.test(h))   { block='h' + /^#+/.exec(h)[0].length; h=h.replace(/^#+ /,''); }
  else if(/^### (.+)$/.test(h)) { block='h3'; h=h.replace(/^### /,''); }
  else if(/^## (.+)$/.test(h))  { block='h2'; h=h.replace(/^## /,''); }
  else if(/^# (.+)$/.test(h))   { block='h1'; h=h.replace(/^# /,''); }
  // (escaped above, so its ">" reads "&gt;" here: the toolbar's Quote
  // button typed "> " and the line showed just that, never a quote)
  else if(/^&gt; (.+)$/.test(h)) { block='blockquote'; h=h.replace(/^&gt; /,''); }
  else if(/^---+$/.test(h))     return '<hr>';
  else if(/^[-*] (.+)$/.test(h))     { block='li';  h=h.replace(/^[-*] /,''); }
  else if(/^\d+\.\s(.+)$/.test(h))   { block='oli'; h=h.replace(/^\d+\.\s/,''); }
  // A bullet under a bullet: indented by a tab (Obsidian's, every one in
  // the DM's session 19 and 21 notes, which showed "	- The lowly goblin…"
  // as typed) or by spaces, one or more. A tab is a level, two spaces are.
  else if(/^([ \t]+)[-*] (.+)$/.test(h)){
    const m = h.match(/^([ \t]+)[-*] (.+)$/);
    const w = [...m[1]].reduce((n, ch) => n + (ch === '\t' ? 2 : 1), 0);
    const depth = Math.max(1, Math.min(4, Math.floor(w / 2)));
    block = 'li-indent-'+depth; h = m[2];
  }
  // Code and [[links]] first, set aside: what's inside them is not
  // formatting ("`code_x_y`", "[[Ice_Spire_Hold]]" lost their underscores to
  // italics, and the link its target).
  const held = [], hold = s => '\x00' + (held.push(s) - 1) + '\x00';
  h = h.replace(/`(.+?)`/g, (_m, c) => hold('<code>' + c + '</code>'));
  h = h.replace(/\[\[([^\]\n]+?)\]\]/g, (_m, target) => {
    const safe = target.replace(/"/g, '&quot;');
    return hold('<a class="note-wiki-link" data-wiki-target="'+safe+'" href="#" title="Jump to note &quot;'+safe+'&quot;">'+target+'</a>');
  });
  // A link: [text](https://…). One to a monster on 5e.tools
  // ("[ogres](https://5e.tools/bestiary.html#ogre_mm)", as the DM's session
  // notes have them) opens its stat block here, with + Add to combat; any
  // other opens in a new tab. All of them showed as typed.
  h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s"]+)\)/g, (_m, text, url, at, all) => {
    const mon = /^https?:\/\/(?:www\.)?5e\.tools\/bestiary\.html#([^_&]+)_([a-z0-9]+)/i.exec(url.replace(/&amp;/g, '&'));
    if (mon){
      let nm = mon[1]; try { nm = decodeURIComponent(nm); } catch(e){}
      // ("6 [ogres](…)": its stat block adds six)
      const cnt = /(?:^|[^\w.])(\d{1,2})\s+$/.exec(all.slice(0, at));
      return hold('<a class="note-mon-link" data-mon="' + nm.replace(/"/g, '&quot;') + '" data-src="' + mon[2].toUpperCase() + '"' + (cnt && +cnt[1] > 1 ? ' data-n="' + (+cnt[1]) + '"' : '') + ' href="' + url + '" title="' + nm.replace(/"/g, '&quot;') + ': its stat block">' + text + '</a>');
    }
    return hold('<a class="note-ext-link" href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + '</a>');
  });
  h = h.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
  h = h.replace(/~~(.+?)~~/g,'<del>$1</del>');
  h = h.replace(/\*(.+?)\*/g,'<em>$1</em>');
  // An underscore inside a word is just an underscore, as in Markdown: a
  // link's "some_path_here" or "frost_giant_jarl" went half italic.
  h = h.replace(/(^|[^A-Za-z0-9_])_(?=\S)(.+?)_(?![A-Za-z0-9_])/g,'$1<em>$2</em>');
  // Wiki-style backlinks — `[[Note Name]]` becomes a clickable chip that
  // jumps to the matching note. Resolution happens at click time so the
  // link survives note renames (matched by name, case-insensitive). The
  // `[[` text was already entity-escaped above so we match `&#91;&#91;` —
  // but the input is already-escaped, so `[[` is literal. The data-attr
  // carries the raw target name; click handler in _wire dispatches.
  h = h.replace(/\x00(\d+)\x00/g, (_m, k) => held[+k]);
  if (block === 'li')  return '<ul><li>'+h+'</li></ul>';
  // Each line is its own list, so each restarted at 1: "1. 2. 3." showed
  // 1, 1, 1. It starts at the number it should show.
  if (block === 'oli'){ const n = num || parseInt(line, 10) || 1; return '<ol' + (n !== 1 ? ' start="' + n + '"' : '') + '><li>'+h+'</li></ol>'; }
  if (block && block.indexOf('li-indent-') === 0){
    const d = +block.slice('li-indent-'.length);
    return '<ul class="md-li-indent-'+d+'"><li>'+h+'</li></ul>';
  }
  if (block) return '<'+block+'>'+h+'</'+block+'>';
  return h;
}

// The monsters a note links to 5e.tools, once each, with the number written
// before the first link to it ("6 [ogres](…)") and the heading it is under.
function _notesMonstersIn(content){
  const out = [], seen = new Set();
  let sect = '';
  String(content || '').split('\n').forEach(line => {
    const hd = /^#{1,6}\s+(.+)$/.exec(line);
    if (hd){ sect = hd[1].replace(/[*_`#]/g, '').trim().slice(0, 40); return; }
    const re = /\[([^\]\n]+)\]\((https?:\/\/(?:www\.)?5e\.tools\/bestiary\.html#([^_&)\s]+)_([a-z0-9]+)[^)\s]*)\)/gi;
    let m;
    while ((m = re.exec(line))){
      let nm = m[3]; try { nm = decodeURIComponent(nm); } catch(e){}
      const ent = _notesMonsterEntry(nm, m[4]); if (!ent || seen.has(ent)) continue;
      seen.add(ent);
      const cnt = /(?:^|[^\w.])(\d{1,2})\s+$/.exec(line.slice(0, m.index));
      // (no number: "a" or "one" is one; a name alone — Shalvus Martholio,
      // under "Characters" — is listed at 0, a reference, not a foe)
      const one = /\b(?:a|an|one)\s+$/i.test(line.slice(0, m.index));
      out.push({ ent, name: nm, src: m[4].toUpperCase(), n: cnt ? +cnt[1] : one ? 1 : 0, sect });
    }
  });
  return out;
}

// A 5e.tools bestiary link's monster in the books: by name and source
// ("ogre", "MM"), else the name in any book.
function _notesMonsterEntry(name, src){
  if (typeof _5eData === 'undefined' || !name) return null;
  const n = String(name).toLowerCase().trim(), s = String(src || '').toUpperCase();
  const mons = _5eData.filter(d => d && d.cat === 'monster' && String(d.name || '').toLowerCase() === n);
  return mons.find(d => String(d._source || '').toUpperCase() === s) || mons[0] || null;
}

registerPanel('notes', {
  title:'Session Notes', icon:'📝',
  _data:null, _editing:false, _editingOriginal:null,
  // 'picker' = source-selector screen, 'local' = current tree+editor pinned
  // to a connected vault. Future: 'onenote'.
  _view: 'picker',
  // Undo/redo is the browser's own, not ours — every edit path goes through
  // execCommand so the textarea's native history stays intact.
  // Toolbar collapse state. Matches the battlemap pattern — same localStorage
  // contract, same UX (small "▾ Toolbar" chip to restore when hidden). The
  // formatting bar eats 70px of vertical space on a phone, so being able to
  // tuck it away while reading / writing long notes is worth more than the
  // taps it saves on power users.
  _toolbarHidden: (function(){ try { return localStorage.getItem('skt-notes-toolbar-hidden') === '1'; } catch(e){ return false; } })(),
  // Hide the file tree and give the whole panel to the note. Same idiom and
  // same persistence as the formatting toolbar above: set it once and it
  // stays set, because a DM reading out a session's worth of prose wants the
  // width, not the list of everything they didn't open.
  // Only ever applied when a file is actually open: the toggle that brings the
  // tree back lives in the editor header, so hiding it with nothing selected
  // would leave an empty panel and no way out of it.
  _treeHidden: (function(){ try { return localStorage.getItem('skt-notes-tree-hidden') === '1'; } catch(e){ return false; } })(),
  // Showing what has been sent to the players' phones (the handouts) instead
  // of the notes. Handouts used to be a window of their own beside this one;
  // a letter the party finds is usually a note the DM already wrote, so it
  // lives here now — "📜 Send…" on any note, and this view for the rest.
  _sent: false,

  mount(body){
    this._body = body;
    if (typeof layout !== 'undefined' && layout.notes && layout.notes.sent){ this._sent = true; delete layout.notes.sent; }
    if (!this._data) this._data = _notesHydrate();
    // Commit + flush on tab hide/close so an edit typed in the last 800 ms
    // isn't lost when the page goes away (unmount() won't fire on tab close).
    // visibilitychange→hidden is the reliable signal (fires before pagehide on
    // mobile + desktop); pagehide is the belt-and-suspenders for hard closes.
    if (!this._onPageHide){
      this._onPageHide = () => {
        this._commitEditing();
        if (window.notesSync   && window.notesSync.flushPending)   window.notesSync.flushPending();
        if (window.dropboxSync && window.dropboxSync.flushPending) window.dropboxSync.flushPending();
      };
      this._onVisChange = () => { if (document.visibilityState === 'hidden') this._onPageHide(); };
      window.addEventListener('pagehide', this._onPageHide);
      document.addEventListener('visibilitychange', this._onVisChange);
    }
    // Attach the divider's document-level mousemove/mouseup ONCE per mount.
    // (Previously these were re-attached inside _wireDivider() — which runs
    // from _wire() on every _render() — so each sync-pull poll added a new
    // closure-retaining listener, leaking the panel and slowing every
    // document click. Now there's exactly one pair, gated on
    // this._dividerDrag which the divider's mousedown sets up.)
    if (!this._onDividerMove){
      this._onDividerMove = (e) => {
        const drag = this._dividerDrag; if (!drag) return;
        const b = this._body; if (!b) return;
        const tree = b.querySelector('.notes-tree');
        const root = b.querySelector('.notes-shell');
        if (!tree || !root) return;
        const z = ((typeof getZoom === 'function') ? getZoom() : 1) * (typeof sktPageZoom === 'function' ? sktPageZoom() : 1);
        const rootW = root.getBoundingClientRect().width / z;
        const min = 160, max = Math.max(min + 100, rootW - 320);
        let w = drag.ow + (e.clientX - drag.sx) / z;
        w = Math.max(min, Math.min(max, w));
        tree.style.flex = `0 0 ${w}px`;
        tree.style.width = w + 'px';
        try { localStorage.setItem('skt-notes-treew', String(w)); } catch(err){}
      };
      this._onDividerUp = () => {
        if (this._dividerDrag){
          this._dividerDrag = null;
          document.body.style.cursor = '';
        }
      };
      document.addEventListener('mousemove', this._onDividerMove);
      document.addEventListener('mouseup', this._onDividerUp);
    }
    // Source preference order on mount:
    //  1. Dropbox if a token is configured (the "always logged in" shared
    //     account) — auto-skips the picker entirely. notesSync is NOT
    //     started in this branch so the browser doesn't prompt for File
    //     System Access permission for a stale local-vault handle.
    //  2. Local folder if a vault from a prior session is still connected.
    //  3. Otherwise show the picker.
    //
    // A PLAYER gets neither. The Dropbox token ships to every device, so this
    // branch used to run on players' phones too: they took the full Dropbox
    // view — the DM's whole note tree, any note readable with one click, a
    // working editor — and every edit they made was written through to the
    // DM's Dropbox. A player has no note source; they see what is shared.
    if (document.body.classList.contains('player-mode')){
      this._view = 'player';
    } else if (window.dropboxSync && window.dropboxSync.isConfigured()){
      this._initDropbox();
      this._view = 'dropbox';
    } else if (window.notesSync && window.notesSync.isConnected && window.notesSync.isConnected()){
      this._initLocalSync();
      this._view = 'local';
    }
    // Else: picker view — neither adapter is started until the user picks one.
    this._render();
  },

  // Wire the Dropbox adapter — BACKUP MIRROR ONLY (sync redesign step 3).
  // Notes now sync device-to-device through Firebase like everything else
  // (per-note entity nodes — fast, no polling, no delete-resurrection class
  // of bugs). Dropbox keeps receiving write-through pushes on every edit /
  // rename / delete so the .md mirror stays fresh, but it is no longer a
  // sync SOURCE: no polling, no mount-time fullSync merging Dropbox back
  // into the app. A manual "Pull from Dropbox backup" stays available in
  // the vault menu for disaster recovery.
  _initDropbox(){
    const ds = window.dropboxSync; if (!ds) return;
    if (this._dropboxWired) return;
    this._dropboxWired = true;
    ds.init(() => this._editing);
    ds.onStatus(() => { if (this._body) this._renderVaultPill(); });
    // Dropbox can raise the same two-sided-change conflicts the vault does,
    // and the resolver banner is adapter-agnostic — it only ever needed
    // subscribing to. Without this the Dropbox adapter would detect a
    // conflict and have nowhere to show it.
    if (typeof ds.onConflict === 'function'){
      ds.onConflict(list => {
        this._pendingConflicts = list || [];
        if (this._body) this._render();
      });
    }
  },

  // Whichever sync adapter is driving the current view. The conflict resolver
  // talks to this rather than hard-coding notesSync, which used to mean a
  // Dropbox conflict could never be resolved from the UI.
  _activeSync(){
    if (this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured()) return window.dropboxSync;
    if (window.notesSync && window.notesSync.isConnected && window.notesSync.isConnected()) return window.notesSync;
    return null;
  },

  // Wire the local-folder adapter. Idempotent — only attaches once.
  // (the subscriptions once; the polling and the pull redraw on every mount —
  // unmount stops them, and a reopened Notes window never started them again,
  // so a folder vault went quiet for the rest of the session)
  _initLocalSync(){
    const ns = window.notesSync; if (!ns) return;
    ns._onPullCallback = () => { if (!this._editing && this._body) this._renderKeepScroll(); };
    if (this._localSyncWired){ ns.startPolling(() => this._data); return; }
    this._localSyncWired = true;
    ns.init(() => this._editing);
    ns.onStatus(() => { if (this._body) this._renderVaultPill(); });
    // Conflict subscription — when notes-sync detects a two-sided change,
    // surface a banner so the user can review and choose a winner.
    if (typeof ns.onConflict === 'function'){
      ns.onConflict(list => {
        // (every sync reports, conflicts or none — every 8 s with a folder
        // vault: the window was redrawn under a title being renamed)
        const was = JSON.stringify(this._pendingConflicts || []), now = JSON.stringify(list || []);
        this._pendingConflicts = list || [];
        if (this._body && was !== now) this._render();
      });
    }
    ns.startPolling(() => this._data);
  },
  unmount(){
    this._commitEditing();
    // Clear the editing flag on the way out. realtime.js asks this panel
    // whether it is mid-edit before applying a remote note update — and with
    // the panel closed nothing else ever clears the flag, because the only
    // other place that does is _render(). Closing the panel while the cursor
    // sat in a note therefore held off every note update for the rest of the
    // session: another device's writes arrived, were skipped, and the DM went
    // on seeing their own copy. Silent, permanent, and invisible.
    this._editing = false;
    this._editingOriginal = null;
    // Flush any debounced push before tearing down so a just-typed edit isn't
    // stranded in the 800 ms window when the panel closes.
    if (window.notesSync   && window.notesSync.flushPending)   window.notesSync.flushPending();
    if (window.dropboxSync && window.dropboxSync.flushPending) window.dropboxSync.flushPending();
    if (this._onPageHide){
      window.removeEventListener('pagehide', this._onPageHide);
      document.removeEventListener('visibilitychange', this._onVisChange);
      this._onPageHide = null; this._onVisChange = null;
    }
    if (window.notesSync)   { window.notesSync.stopPolling();   window.notesSync._onPullCallback   = null; }
    if (window.dropboxSync) { window.dropboxSync.stopPolling(); window.dropboxSync._onPullCallback = null; }
    if (this._paneObserver){ this._paneObserver.disconnect(); this._paneObserver = null; }
    // Detach the document-level divider listeners attached in mount().
    // Without this, repeated mount/unmount cycles (e.g., reset-layout) would
    // each leave a dangling listener pair.
    if (this._onDividerMove) document.removeEventListener('mousemove', this._onDividerMove);
    if (this._onDividerUp)   document.removeEventListener('mouseup',   this._onDividerUp);
    this._onDividerMove = null;
    this._onDividerUp = null;
    this._dividerDrag = null;
    const H = panelDefs.handouts;
    if (H && H._body){ try { H.unmount(); } catch(e){} }
    this._body = null;
  },

  _save(){
    const me = _getMe();
    if (!this._data.authors) this._data.authors = {};
    this._data.authors[me.id] = {name:me.name, color:me.color};
    try { localStorage.setItem('skt-notes-v2', JSON.stringify(this._data)); }
    catch(e){ if (typeof warnStorageFailure === 'function') warnStorageFailure('session notes', e); }
  },

  _touchSelf(){
    if (!this._data) return;
    this._save();
    if (this._body && !this._editing) this._refreshPreview();
  },

  _selected(){
    return this._data.items.find(i => i.id === this._data.selectedId && i.type === 'file');
  },

  // True when `descId` is `ancestorId` or sits anywhere under it. Used by
  // the drag handler to reject moving a folder into one of its own
  // descendants (which would orphan the subtree).
  _isDescendant(descId, ancestorId){
    if (descId === ancestorId) return true;
    let cur = this._data.items.find(x => x.id === descId);
    // A cycle in the parent chain made this spin forever and hang the tab —
    // verified: with a↔b and an ancestor outside the loop, the early
    // `cur.parent === ancestorId` exit never fires and the walk never ends.
    // The drop handler can't create a cycle (it calls this to prevent exactly
    // that), but a sync merge can: two devices moving A into B and B into A
    // reconcile to one. Track what we've walked and stop.
    const seen = new Set();
    while (cur && cur.parent){
      if (cur.parent === ancestorId) return true;
      if (seen.has(cur.id)) return false;   // cycle — not a descendant, just broken
      seen.add(cur.id);
      cur = this._data.items.find(x => x.id === cur.parent);
    }
    return false;
  },

  // Recompute `order` values on the siblings under `parentId`. Two modes:
  //   • `end:true` → put `movedId` at the bottom of its new siblings.
  //   • `end:false, anchorId, before` → insert `movedId` immediately
  //     before/after `anchorId` among its siblings.
  // Order values are renumbered 10, 20, 30… so future inserts have room
  // without renumbering everyone.
  _reorderSiblings(parentId, movedId, end, anchorId, before){
    const all = this._data.items.filter(x => (x.parent || null) === (parentId || null));
    // Keep current sort (folders first, then by existing order then alpha)
    // before we insert/move so the user sees a stable result.
    all.sort((a,b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      const ao = (typeof a.order === 'number') ? a.order : Infinity;
      const bo = (typeof b.order === 'number') ? b.order : Infinity;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    });
    // Pull the moved item out of its current position.
    const withoutMoved = all.filter(x => x.id !== movedId);
    const moved = this._data.items.find(x => x.id === movedId);
    if (!moved) return;
    let next;
    if (end || !anchorId){
      next = withoutMoved.concat([moved]);
    } else {
      const ai = withoutMoved.findIndex(x => x.id === anchorId);
      if (ai < 0) next = withoutMoved.concat([moved]);
      else {
        const insertAt = before ? ai : ai + 1;
        next = withoutMoved.slice(0, insertAt).concat([moved]).concat(withoutMoved.slice(insertAt));
      }
    }
    next.forEach((it, i) => { it.order = (i + 1) * 10; });
  },

  // Build a sorted tree from the flat items list. Items with an explicit
  // `order` number sort by that first (manual drag-reorder); anything
  // without falls back to alphabetical. Folders always cluster before files
  // so the visual hierarchy stays clean even after manual ordering.
  _buildTree(){
    const byParent = new Map();
    // _renderTree only ever walks down from '__root__', so an item whose
    // parent id doesn't resolve lands in a bucket nobody visits: it stays in
    // items[], keeps saving, keeps syncing, and is invisible and unreachable
    // in the UI. Local deletes cascade so they can't cause this, but a sync
    // can — delete a folder on one device while another adds a note inside
    // it, and the merge leaves that note pointing at something gone. Surface
    // dangling parents at the root instead of losing them.
    const byId = new Map(this._data.items.map(x => [x.id, x]));
    const limit = this._data.items.length + 1;
    const bucketFor = (it) => {
      if (!it.parent || !byId.has(it.parent)) return '__root__';
      // Anything inside a parent cycle is equally unreachable from the root,
      // so walk up and bail out if the chain runs longer than the number of
      // items — which it can only do by looping.
      let cur = it, steps = 0;
      while (cur && cur.parent && byId.has(cur.parent)){
        if (++steps > limit) return '__root__';
        cur = byId.get(cur.parent);
      }
      return it.parent;
    };
    this._data.items.forEach(it => {
      const k = bucketFor(it);
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(it);
    });
    byParent.forEach(arr => arr.sort((a,b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      const ao = (typeof a.order === 'number') ? a.order : Infinity;
      const bo = (typeof b.order === 'number') ? b.order : Infinity;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    }));
    return byParent;
  },

  // Re-render while keeping the click-to-edit preview's scroll position.
  // Used by the sync-pull callbacks: a remote change (or another tab's edit)
  // shouldn't yank the DM back to the top of a long note they're reading.
  _renderKeepScroll(){
    const area = this._body && this._body.querySelector('.notes-edit-area');
    const st = area ? area.scrollTop : 0;
    this._render();
    const area2 = this._body && this._body.querySelector('.notes-edit-area');
    if (area2) area2.scrollTop = st;
  },

  _render(){
    const b = this._body; if (!b) return;
    b.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden';
    if (this._sent && this._view !== 'player'){ this._renderSentView(); return; }
    // A player never reaches _wire(): that is the DM's tree, editor, rename,
    // delete and drag handling, and none of it belongs on a player's screen.
    if (this._view === 'player'){
      this._editing = false;
      this._renderPlayerView();
      this._applyViewSettings();
      this._wirePlayer();
      return;
    }
    if      (this._view === 'dropbox') this._renderDropboxView();
    else if (this._view === 'local')   this._renderLocalView();
    else                                this._renderPickerView();
    this._editing = false;
    this._applyViewSettings();
    this._observePaneResize();
    this._wire();
  },

  // ── Sent to players ───────────────────────────────────────────────────────
  // The handouts panel, mounted whole: composing a picture or a note from
  // scratch, Show again, Delete. openPanel('handouts') lands here.
  select(id){
    if (id === 'handouts'){ this._sent = true; if (this._body) this._render(); }
  },
  showSent(on){
    this._sent = !!on;
    const H = panelDefs.handouts;
    if (!on && H && H._body){ try { H.unmount(); } catch(e){} }
    this._render();
  },
  _renderSentView(){
    const b = this._body;
    const H = panelDefs.handouts;
    if (H && H._body){ try { H.unmount(); } catch(e){} }
    b.innerHTML = '<div class="notes-sent">'
      + '<div class="notes-editor-head notes-sent-head">'
      +   '<button class="btn small" data-notes-sent="back" title="Back to your notes">← Notes</button>'
      +   '<span class="notes-file-title notes-file-title-ro">' + ICO('i-scroll') + ' Sent to players</span>'
      + '</div><div class="notes-sent-body"></div></div>';
    b.querySelector('[data-notes-sent="back"]').addEventListener('click', () => this.showSent(false));
    if (H) H.mount(b.querySelector('.notes-sent-body'));
  },
  // Send this note: a copy that pops up, or a live read-only copy in their
  // Notes (file.shared: true for everyone, or a list of character ids).
  _sendNote(file){
    if (!file || typeof sktSendToPlayers !== 'function') return null;
    this._commitEditing();
    return sktSendToPlayers({ title: file.name, text: file.content || '' }, {
      note: {
        shared: file.shared || null,
        setShared: v => { file.shared = v || false; this._save(); this._renderKeepScroll(); },
      },
    });
  },

  // ── What a player sees ────────────────────────────────────────────────────
  // One list, two kinds of note:
  //   • the player's OWN notes — theirs to create, rename, edit and delete;
  //   • notes the DM switched on with "👁 Players" — read-only.
  //
  // Own notes live in the DM's tree under "Player notes" / <character>,
  // stamped owner = that character's id, so the DM can read every one of
  // them. Sync lets a player write only notes their character owns (notes
  // playerWritable in realtime.js); the rest of the DM's notes stay refused.
  //
  // Before any of this, a player got the DM's full Dropbox view: every note,
  // "DM only" ones included, readable with one click, and a working editor
  // over all of it.
  _playerPc(){ return (typeof paPc === 'function') ? paPc() : null; },
  _myNotes(){
    const pc = this._playerPc();
    return pc ? (this._data.items || []).filter(i => i.type === 'file' && i.owner === pc.id) : [];
  },
  // Notes the DM put in players' Notes with "Send… → Keep it in their
  // Notes": shared is true (everyone) or a list of character ids. It used to
  // need the Notes window shared too, which the window menu never offered —
  // so a note shown this way reached nobody.
  _sharedNotes(){
    const pc = this._playerPc();
    return (this._data.items || []).filter(i => i.type === 'file' && !(pc && i.owner === pc.id)
      && (i.shared === true || (Array.isArray(i.shared) && pc && i.shared.includes(pc.id))));
  },
  // The folders a player's notes sit in, created on first use. Both are
  // writes the sync rules allow: the shared root once, the character's own
  // folder because the character owns it.
  _ensurePlayerFolders(pc){
    const items = this._data.items;
    const ROOT = window.SKT_PLAYER_NOTES_ROOT || 'pn_root';
    if (!items.some(i => i.id === ROOT)){
      items.push({ id: ROOT, type: 'folder', name: 'Player notes', parent: null, expanded: true });
    }
    const fid = 'pnf_' + pc.id;
    if (!items.some(i => i.id === fid)){
      items.push({ id: fid, type: 'folder', name: pc.name, parent: ROOT, owner: pc.id, expanded: false });
    }
    return fid;
  },
  _renderPlayerView(){
    const b = this._body;
    const pc = this._playerPc();
    const all = [...this._myNotes().map(n => ({ n, own: true })),
                 ...this._sharedNotes().map(n => ({ n, own: false }))];
    // What the DM sent to this phone — handouts and whispers. They had a tab
    // of their own; they are notes from the DM, so they sit with the notes.
    const hos = (typeof paMyHandouts === 'function' ? paMyHandouts() : [])
      .map(h => ({ n: { id: 'ho:' + h.id, name: h.title || 'Handout' }, ho: h }));
    const every = all.concat(hos);
    if (!every.some(x => x.n.id === this._playerNoteId)) this._playerNoteId = every.length ? every[0].n.id : null;
    const cur = every.find(x => x.n.id === this._playerNoteId);
    const empty = (title, hint) => typeof emptyState === 'function'
      ? emptyState({ icon: 'i-note', title, hint })
      : '<div class="notes-picker-empty">' + esc(title) + '</div>';

    if (!pc && !every.length){
      b.innerHTML = empty('No notes yet', 'Pick your character on the You tab to keep your own notes here.');
      return;
    }
    const chips = all.map(({ n, own }) =>
      '<button class="btn small' + (n.id === this._playerNoteId ? ' active' : '') + '" data-player-note="' + esc(n.id) + '"'
      + (own ? '' : ' title="Shared by the DM — read-only"') + '>' + (own ? '' : '👁 ') + esc(n.name) + '</button>').join('');
    const add = pc ? '<button class="btn small primary" data-player-new>+ New note</button>' : '';
    const fromDm = hos.length ? '<span class="notes-player-group">From the DM</span>' + hos.map(({ n, ho }) =>
      '<button class="btn small' + (n.id === this._playerNoteId ? ' active' : '') + '" data-player-note="' + esc(n.id) + '">'
      + (ho.whisper ? '🤫 ' : '📜 ') + esc(n.name) + '</button>').join('') : '';
    const list = '<div class="notes-player-list">' + chips + add + fromDm + '</div>';

    let body;
    if (cur && cur.ho){
      body = '<div class="notes-editor-head"><span class="notes-file-title notes-file-title-ro">' + esc(cur.n.name) + '</span>'
        + '<button class="btn small" data-pa-ho="' + esc(cur.ho.id) + '">Show it big</button></div>'
        + '<div class="notes-ho">' + (typeof paHandoutBody === 'function' ? paHandoutBody(cur.ho) : esc(cur.ho.text || '')) + '</div>';
    } else if (!cur){
      body = empty('No notes yet', 'Tap “+ New note” to start one. Your DM can read your notes; other players can’t.');
    } else if (cur.own){
      body = '<div class="notes-editor-head">'
        + '<span class="notes-file-title notes-file-title-ro">' + esc(cur.n.name) + '</span>'
        + '<button class="btn icon-btn" data-player-rename title="Rename">✎</button>'
        + '<button class="btn icon-btn" data-player-delete title="Delete this note">🗑</button>'
        + '</div>'
        + '<textarea class="notes-player-edit" id="note-player-text" spellcheck="true"'
        + ' placeholder="Write anything — it saves as you type.">' + esc(cur.n.content || '') + '</textarea>';
    } else {
      body = '<div class="notes-editor-head"><span class="notes-file-title notes-file-title-ro">' + esc(cur.n.name) + '</span></div>'
        + '<div class="notes-edit-area notes-readonly" id="note-read-area">' + this._renderColored(cur.n) + '</div>';
    }
    // The list goes UNDER the title on a shared note and above an own note's
    // editor; either way it is never the top row, which is where a phone's
    // status area and the turn bar live.
    b.innerHTML = '<div class="notes-player">' + list + body + '</div>';
    if (typeof sktHoFillImgs === 'function') sktHoFillImgs(b);
  },
  // Write the player's text to their note. Refuses anything they don't own —
  // sync would refuse it anyway, but the local copy should not drift either.
  _playerCommit(id, text){
    const pc = this._playerPc();
    const n = (this._data.items || []).find(i => i.id === id);
    if (!pc || !n || n.owner !== pc.id || n.content === text) return;
    // Lines are the character's, by the character's id: the DM's screen
    // colours them in that character's colour (see _lineAuthor).
    n.lineAuthors = _notesUpdateLineAuthors(n.content || '', n.lineAuthors, text, pc.id);
    n.content = text;
    n.updated = Date.now();
    this._save();
  },
  _wirePlayer(){
    const b = this._body; if (!b) return;
    b.querySelectorAll('[data-player-note]').forEach(btn => btn.addEventListener('click', () => {
      this._playerNoteId = btn.dataset.playerNote;
      this._render();
    }));
    b.querySelector('[data-player-new]')?.addEventListener('click', () => {
      const pc = this._playerPc(); if (!pc) return;
      const parent = this._ensurePlayerFolders(pc);
      const id = 'pnn_' + (typeof uid === 'function' ? uid() : Date.now().toString(36));
      this._data.items.push({ id, type: 'file', name: 'Note ' + (this._myNotes().length + 1),
                              parent, owner: pc.id, content: '', lineAuthors: [] });
      this._playerNoteId = id;
      this._save();
      this._render();
      b.querySelector('#note-player-text')?.focus();
    });
    const ta = b.querySelector('#note-player-text');
    if (ta){
      const id = this._playerNoteId;
      let t = null;
      // _editing holds off incoming sync while the player is typing (see the
      // notes spec's holdOff), so a remote change can't replace the text box
      // under their thumbs. Cleared on blur, which also saves immediately.
      ta.addEventListener('focus', () => { this._editing = true; });
      ta.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => this._playerCommit(id, ta.value), 400);
      });
      ta.addEventListener('blur', () => {
        clearTimeout(t);
        this._playerCommit(id, ta.value);
        this._editing = false;
      });
    }
    b.querySelector('[data-player-rename]')?.addEventListener('click', () => {
      const n = this._myNotes().find(x => x.id === this._playerNoteId); if (!n) return;
      showModal('Rename note', [{ id: 'name', label: 'Name', type: 'text', value: n.name }], 'Save').then(r => {
        if (!r || !r.name || !r.name.trim()) return;
        n.name = r.name.trim().slice(0, 80);
        this._save(); this._render();
      });
    });
    b.querySelector('[data-player-delete]')?.addEventListener('click', () => {
      const n = this._myNotes().find(x => x.id === this._playerNoteId); if (!n) return;
      const go = ok => {
        if (!ok) return;
        // Recorded BEFORE the save: sync only lets a player delete a note of
        // their own that they deleted on purpose, never one that is merely
        // missing from their copy.
        if (typeof window.sktMarkNoteDeleted === 'function') window.sktMarkNoteDeleted(n.id);
        this._data.items = this._data.items.filter(i => i.id !== n.id);
        this._playerNoteId = null;
        this._save(); this._render();
      };
      if (typeof showConfirm === 'function'){
        showConfirm('Delete “' + n.name + '”? This can’t be undone.',
                    { title: 'Delete note', confirmLabel: 'Delete', danger: true }).then(go);
      } else go(window.confirm('Delete “' + n.name + '”?'));
    });
  },


  // Dropbox view — identical structure to local view; only the header label
  // differs. The same tree, editor, toolbar, undo stack, settings popover,
  // etc. all keep working unchanged.
  _renderDropboxView(){
    const b = this._body;
    const sel = this._selected();
    const tree = this._buildTree();
    b.innerHTML = `
      <div class="notes-shell${(this._treeHidden && sel) ? ' tree-hidden' : ''}">
        <div class="notes-tree">
          <div class="notes-tree-head">
            <button class="btn icon-btn" data-act="back-to-picker" title="Choose a different source">←</button>
            <span class="notes-tree-title">DROPBOX</span>
            <span style="flex:1"></span>
            <button class="btn icon-btn" data-act="add-folder" title="New folder">${ICO('i-folder')}<span class="tb-plus">+</span></button>
            <button class="btn icon-btn" data-act="add-file" title="New file">${ICO('i-note')}<span class="tb-plus">+</span></button>
            <button class="btn icon-btn" data-act="notes-sent" title="Sent to players — the handouts on their phones">${ICO('i-scroll')}</button>
            <span class="notes-vault-pill" id="notes-vault-pill"></span>
          </div>
          <div class="notes-tree-body">${this._renderTree(tree, null, 0)}</div>
        </div>
        <div class="notes-divider" id="notes-divider" title="Drag to resize"></div>
        <div class="notes-editor">
          ${sel ? this._renderEditor(sel) : emptyState({ icon:'i-note', title:'No file open',
              hint:'Pick one from the tree, or use the new-file button above.' })}
        </div>
      </div>`;
  },

  // Read-write the per-tab display preferences (text size %, content width %).
  // Persisted in localStorage so each user's reading preference is theirs and
  // doesn't sync to other party members.
  _getViewSettings(){
    try {
      const raw = localStorage.getItem('skt-notes-view-v1');
      if (raw){
        const o = JSON.parse(raw) || {};
        return { textSize: Math.max(50, Math.min(300, +o.textSize||110)),
                 contentWidth: Math.max(0, Math.min(100, +o.contentWidth||73)) };
      }
    } catch(_){}
    return { textSize: 110, contentWidth: 73 };
  },
  _saveViewSettings(s){
    try { localStorage.setItem('skt-notes-view-v1', JSON.stringify(s)); } catch(_){}
  },
  _applyViewSettings(){
    const area = this._body && this._body.querySelector('.notes-edit-area');
    if (!area) return;
    const s = this._getViewSettings();
    // Font-size scales the entire preview; 100 % = 13px (the base from CSS).
    area.style.fontSize = (13 * s.textSize / 100).toFixed(1) + 'px';
    // Content width: constrain each LINE (.nl) via a CSS variable, not the
    // whole edit area. That way the editable surface always fills the pane
    // (clicking anywhere on the right works), but text wraps at the
    // requested column width. A 30 % floor keeps the column readable.
    //
    // Auto-disable when the pane itself is narrow — below 500 px the slider
    // would only make already-cramped text narrower, so we just fill the
    // pane regardless of slider position.
    const paneW = area.getBoundingClientRect().width;
    const effective = (paneW < 500 || s.contentWidth >= 100)
      ? 100
      : Math.max(30, s.contentWidth);
    area.style.setProperty('--note-line-width', effective + '%');
    // Clear any leftover max-width from earlier revisions.
    area.style.maxWidth = '';
    area.style.marginLeft = '';
    area.style.marginRight = '';
    area.style.textAlign = '';
  },

  // Watch the editor pane for size changes (window resize, divider drag)
  // and re-run _applyViewSettings so the narrow-pane threshold flips at
  // the right moment without needing a re-render.
  _observePaneResize(){
    if (this._paneObserver){ this._paneObserver.disconnect(); this._paneObserver = null; }
    const editor = this._body && this._body.querySelector('.notes-editor');
    if (!editor || typeof ResizeObserver === 'undefined') return;
    this._paneObserver = new ResizeObserver(() => this._applyViewSettings());
    this._paneObserver.observe(editor);
  },

  // Source-picker screen — left rail with two source tiles, right pane
  // empty placeholder. Picking Local Folder calls notesSync.connect() and
  // swaps the view to 'local'. OneNote tile is disabled (coming soon).
  _renderPickerView(){
    const b = this._body;
    // Players never get here: mount() gives them the 'player' view. This used
    // to carry its own player message promising that "whatever the DM opens"
    // would appear — which was never true, since the open note is per-device.
    const chromiumOnly = window.notesSync && !window.notesSync.isSupported();
    const dropboxConfigured = window.dropboxSync && window.dropboxSync.isConfigured();
    b.innerHTML = `
      <div class="notes-picker-shell">
        <aside class="notes-picker-side">
          <div class="notes-picker-head">SELECT NOTE SOURCE</div>
          <div class="notes-picker-tiles">
            <button class="notes-source-tile${dropboxConfigured?'':' disabled'}" data-act="src-dropbox"${dropboxConfigured?'':' disabled title="Dropbox not configured — paste a token in js/sync/dropbox-config.js"'}>
              <span class="tile-icon">${ICO('i-cloud')}</span>
              <span class="tile-label">DROPBOX</span>
              ${dropboxConfigured?'':'<span class="tile-coming">Not configured</span>'}
            </button>
            <button class="notes-source-tile${chromiumOnly?' disabled':''}" data-act="src-local"${chromiumOnly?' disabled title="Local Folder requires Chromium (Chrome/Edge/Opera)"':''}>
              <span class="tile-icon">${ICO('i-folder')}</span>
              <span class="tile-label">LOCAL FOLDER</span>
              ${chromiumOnly?'<span class="tile-coming">Chromium only</span>':''}
            </button>
          </div>
          <button class="btn notes-picker-sent" data-act="notes-sent" title="The handouts on the players' phones">${ICO('i-scroll')} Sent to players</button>
        </aside>
        <div class="notes-picker-empty">${emptyState({ icon: 'i-note', title: 'Choose where your notes live', hint: 'A folder on this computer, or Dropbox once it is set up. Pick one on the left.' })}</div>
      </div>`;
  },

  // Tree + editor view, scoped to the local-folder source.
  _renderLocalView(){
    const b = this._body;
    const sel = this._selected();
    const tree = this._buildTree();
    const conflicts = this._pendingConflicts || [];
    const conflictBanner = conflicts.length
      ? `<div class="notes-conflict-banner" data-act="open-conflicts" title="Review the differences and pick a winner">
           ⚠ ${conflicts.length} sync conflict${conflicts.length===1?'':'s'} — click to resolve
         </div>`
      : '';
    b.innerHTML = `
      <div class="notes-shell${(this._treeHidden && sel) ? ' tree-hidden' : ''}">
        <div class="notes-tree">
          <div class="notes-tree-head">
            <button class="btn icon-btn" data-act="back-to-picker" title="Choose a different source">←</button>
            <span class="notes-tree-title">LOCAL FOLDER</span>
            <span style="flex:1"></span>
            <button class="btn icon-btn" data-act="add-folder" title="New folder">${ICO('i-folder')}<span class="tb-plus">+</span></button>
            <button class="btn icon-btn" data-act="add-file" title="New file">${ICO('i-note')}<span class="tb-plus">+</span></button>
            <button class="btn icon-btn" data-act="notes-sent" title="Sent to players — the handouts on their phones">${ICO('i-scroll')}</button>
            <span class="notes-vault-pill" id="notes-vault-pill"></span>
          </div>
          ${conflictBanner}
          <div class="notes-tree-body">${this._renderTree(tree, null, 0)}</div>
        </div>
        <div class="notes-divider" id="notes-divider" title="Drag to resize"></div>
        <div class="notes-editor">
          ${sel ? this._renderEditor(sel) : emptyState({ icon:'i-note', title:'No file open',
              hint:'Pick one from the tree, or use the new-file button above.' })}
        </div>
      </div>`;
  },

  _renderTree(tree, parentId, depth){
    const kids = tree.get(parentId || '__root__') || [];
    return kids.map(it => {
      if (it.type === 'folder') {
        const expanded = it.expanded !== false;
        return `<div class="notes-tree-row notes-folder" data-id="${it.id}" data-act="toggle-folder" draggable="true" style="padding-left:${8+depth*14}px">
            <span class="caret">${expanded?'▾':'▸'}</span>
            <span class="notes-tree-name">${esc(it.name)}</span>
            <span class="notes-tree-actions">
              <button class="icon-btn" data-act="add-file-in" data-id="${it.id}" title="New file in folder"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg></button>
              <button class="icon-btn" data-act="rename" data-id="${it.id}" title="Rename"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z"/><line x1="10" y1="4" x2="12" y2="6"/></svg></button>
              <button class="icon-btn danger" data-act="delete" data-id="${it.id}" title="Delete"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 5h10M6 5V3.5h4V5M5 5l.6 8.2c0 .5.4.8.9.8h3c.5 0 .9-.3.9-.8L11 5"/></svg></button>
            </span>
          </div>
          ${expanded ? this._renderTree(tree, it.id, depth+1) : ''}`;
      } else {
        const sel = it.id === this._data.selectedId ? ' selected' : '';
        return `<div class="notes-tree-row notes-file${sel}" data-id="${it.id}" data-act="select-file" draggable="true" style="padding-left:${8+depth*14+12}px">
          <span class="notes-tree-name">${esc(it.name)}.md${it.shared ? ' <span class="notes-shared-mark" title="In players’ Notes">👁</span>' : ''}</span>
          <span class="notes-tree-actions">
            <button class="icon-btn" data-act="rename" data-id="${it.id}" title="Rename"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z"/><line x1="10" y1="4" x2="12" y2="6"/></svg></button>
            <button class="icon-btn danger" data-act="delete" data-id="${it.id}" title="Delete"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 5h10M6 5V3.5h4V5M5 5l.6 8.2c0 .5.4.8.9.8h3c.5 0 .9-.3.9-.8L11 5"/></svg></button>
          </span>
        </div>`;
      }
    }).join('');
  },

  // The monsters a note links, as many as it says: one dialog, a number for
  // each (0 leaves it out), into the fight — one Undo for all of them — or
  // the Encounter Builder. Session 21's Goldenfields was four stat blocks
  // opened one by one.
  async _fightFromNote(file){
    const L = _notesMonstersIn(file && file.content);
    if (!L.length || typeof showModal !== 'function') return;
    const fields = L.map((x, i) => ({ id: 'm' + i, type: 'number', min: 0, max: 50, value: x.n,
      label: esc(x.ent.name) + ' <span class="dim">(' + esc(x.ent._source || x.src) + (x.sect ? ' · ' + esc(x.sect) : '') + ')</span>' }));
    const enc = panelDefs.encounter && typeof panelDefs.encounter.addEntry === 'function';
    if (enc) fields.push({ id: 'into', type: 'select', label: 'Into', value: 'combat', options: [{ value: 'combat', label: 'The fight (Combat Tracker)' }, { value: 'encounter', label: 'The Encounter Builder' }] });
    // 34 monsters were 34 full cards in the tracker: grouping makes one card
    // a kind, a row each. Offered when it's off and the note has a crowd
    // (ticked from 8), and set only when they go into the fight.
    const grouped = !!(state.settings && state.settings.combatGroupSimilar);
    const crowd = L.reduce((a, x) => a + (x.n || 0), 0);
    if (!grouped && L.some(x => x.n > 1)) fields.push({ id: 'group', type: 'checkbox', value: crowd >= 8,
      label: 'Group identical monsters — one card each kind' });
    const r = await showModal('Monsters in ' + (file.name || 'this note'), fields, 'Add them');
    if (!r) return;
    const pick = L.map((x, i) => ({ ent: x.ent, n: Math.max(0, Math.min(50, Math.floor(+r['m' + i] || 0))) })).filter(x => x.n > 0);
    if (!pick.length) return;
    const total = pick.reduce((a, x) => a + x.n, 0), what = pick.map(x => x.n + ' ' + x.ent.name).join(', ');
    if (enc && r.into === 'encounter'){
      pick.forEach(x => panelDefs.encounter.addEntry(x.ent, x.n));
      if (typeof showToast === 'function') showToast('Encounter Builder: + ' + what);
      return;
    }
    const C = panelDefs.combat; if (!C || typeof C.addMonster !== 'function') return;
    if (r.group && !grouped){ state.settings.combatGroupSimilar = true; save(); }
    const go = () => pick.forEach(x => { for (let k = 0; k < x.n; k++) C.addMonster(x.ent, { quiet: true }); });
    if (typeof sktUndoable === 'function') sktUndoable('Added ' + total + ': ' + what, go, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'] });
    else { go(); if (typeof showToast === 'function') showToast('Added ' + total + ': ' + what); }
  },

  _renderEditor(file){
    const tbHidden = !!this._toolbarHidden;
    const trHidden = !!this._treeHidden;
    return `<div class="notes-editor-head">
        <button class="btn icon-btn" data-act="notes-toggle-tree"
          title="${trHidden ? 'Show the file list' : 'Hide the file list — the whole panel becomes the note'}"
          >${trHidden ? '☰' : '⇤'}</button>
        <input class="notes-file-title" type="text" value="${esc(file.name)}" data-act="rename-inline">
        <span class="notes-file-tag">MARKDOWN</span>
        ${(() => { const L = _notesMonstersIn(file.content); return L.length ? `<button class="btn small" data-act="notes-fight" title="Monsters in this note — ${esc(L.map(x => (x.n ? x.n + ' ' : '') + x.ent.name).join(', '))} — into the fight or the Encounter Builder, as many as it says" aria-label="${L.length} monster${L.length > 1 ? 's' : ''} in this note">${ICO('i-combat')} ${L.length}</button>` : ''; })()}
        <button class="btn small notes-send-btn${file.shared ? ' active' : ''}" data-act="notes-send"
          title="${file.shared ? 'In players\u2019 Notes — click to change who, or stop sharing' : 'Send this note to the players\u2019 phones — a copy now, or kept in their Notes'}"
          >${file.shared ? ICO('i-eye') + ' Shared…' : ICO('i-scroll') + ' Send…'}</button>
        <!-- No spacer here: the title is already flex:1, and a second flex:1
             beside it took half the free room and truncated every title. -->
        <button class="btn small" id="note-download" title="Save to desktop">${ICO('i-save')}</button>
        <button class="btn icon-btn" data-act="notes-refresh" title="Sync now (pull latest from disk)">${ICO('i-refresh')}</button>
        <button class="btn icon-btn" data-act="notes-settings" title="Display settings">${ICO('i-gear')}</button>
        <button class="btn icon-btn ${tbHidden?'':'active'}" data-act="notes-toggle-toolbar" title="${tbHidden?'Show formatting toolbar':'Hide formatting toolbar (more room to write)'}" style="font-size:var(--fs-lg)">${tbHidden?'▼ Tools':'▲'}</button>
      </div>
      ${tbHidden ? '' : `<div class="notes-toolbar-2">
        <button class="btn" data-nact="bold"   title="Bold (Ctrl+B)"><b>B</b></button>
        <button class="btn" data-nact="italic" title="Italic (Ctrl+I)"><i>I</i></button>
        <button class="btn" data-nact="strike" title="Strikethrough"><span style="text-decoration:line-through">S</span></button>
        <button class="btn" data-nact="code"   title="Inline code">&lt;/&gt;</button>
        <span class="notes-tb-sep"></span>
        <button class="btn" data-nact="h1" title="Heading 1">H1</button>
        <button class="btn" data-nact="h2" title="Heading 2">H2</button>
        <button class="btn" data-nact="h3" title="Heading 3">H3</button>
        <span class="notes-tb-sep"></span>
        <button class="btn" data-nact="bullet" title="Bullet list"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="3" cy="4" r="1" fill="currentColor"/><circle cx="3" cy="8" r="1" fill="currentColor"/><circle cx="3" cy="12" r="1" fill="currentColor"/><line x1="6" y1="4" x2="14" y2="4"/><line x1="6" y1="8" x2="14" y2="8"/><line x1="6" y1="12" x2="14" y2="12"/></svg></button>
        <button class="btn" data-nact="numlist" title="Numbered list">1.</button>
        <button class="btn" data-nact="indent" title="Indent list item">→</button>
        <span class="notes-tb-sep"></span>
        <button class="btn" data-nact="quote"     title="Blockquote"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M3 4h4v4H5c0 1.5 1 2.5 2 2.5V12c-2.5 0-4-1.7-4-4V4zm6 0h4v4h-2c0 1.5 1 2.5 2 2.5V12c-2.5 0-4-1.7-4-4V4z"/></svg></button>
        <button class="btn" data-nact="codeblock" title="Code block">{ }</button>
        <button class="btn" data-nact="hr"        title="Horizontal rule">—</button>
        <button class="btn" data-nact="table"     title="Insert table"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="3" width="12" height="10" rx="1"/><line x1="2" y1="7" x2="14" y2="7"/><line x1="2" y1="10" x2="14" y2="10"/><line x1="6" y1="3" x2="6" y2="13"/><line x1="10" y1="3" x2="10" y2="13"/></svg></button>
        <span class="notes-tb-sep"></span>
        <button class="btn" data-nact="undo" title="Undo (Ctrl+Z)">${ICO('i-undo')}</button>
        <button class="btn" data-nact="redo" title="Redo (Ctrl+Shift+Z)">${ICO('i-redo')}</button>
      </div>`}
      <div class="notes-edit-area" id="note-edit-area">${this._renderColored(file)}</div>`;
  },

  // Floating settings popover anchored under the ⚙ button. Holds the
  // per-tab "how should this notes panel look" controls — text size and
  // content width — both as range sliders that update the preview live.
  // Render the per-author color list that goes inside the settings popover.
  // Each line is `<swatch> <name input> <delete>` so the user can rename
  // / recolor their own entry and remove stale collaborator entries. The
  // "me" row is highlighted and its swatch writes back to skt-me-v1 (the
  // global identity), which the rest of the app reads from too.
  _renderAuthorsSection(){
    const authors = this._data?.authors || {};
    const meId = (typeof _getMe === 'function') ? _getMe().id : null;
    const ids = Object.keys(authors);
    if (!ids.length){
      return `<div class="nvs-field"><div class="nvs-row"><span class="nvs-label">Authors</span></div>
        <p style="font-size:var(--fs-xs);color:var(--text-dim);margin:2px 0 0">No collaborators yet — each browser that edits a note will appear here with its identity color.</p>
      </div>`;
    }
    // Put "me" first.
    ids.sort((a, b) => (a === meId ? -1 : b === meId ? 1 : 0));
    const rows = ids.map(id => {
      const a = authors[id] || {};
      const isMe = id === meId;
      return `<div class="nvs-author-row" data-author-id="${esc(id)}">
        <input type="color" class="nvs-author-color" value="${esc(a.color || '#888888')}" title="Color">
        <input type="text"  class="nvs-author-name"  value="${esc(a.name || 'Anonymous')}" ${isMe ? '' : 'readonly'} title="${isMe ? 'Your display name' : 'Read-only — other collaborator'}">
        ${isMe ? '<span class="nvs-author-tag">you</span>' : '<button class="nvs-author-del" data-author-del="'+esc(id)+'" title="Remove this collaborator from the legend">×</button>'}
      </div>`;
    }).join('');
    return `<div class="nvs-field">
      <div class="nvs-row"><span class="nvs-label">Authors</span></div>
      <div class="nvs-authors-list">${rows}</div>
    </div>`;
  },

  _openViewSettingsPopover(anchor){
    // If already open, close (toggle).
    const existing = document.getElementById('notes-view-settings-pop');
    if (existing){ existing.remove(); return; }
    const s = this._getViewSettings();
    const pop = document.createElement('div');
    pop.id = 'notes-view-settings-pop';
    pop.className = 'notes-settings-pop';
    pop.innerHTML = `
      <div class="nvs-head">
        <span class="nvs-title">Settings</span>
        <button class="btn icon-btn" id="nvs-close" title="Close">×</button>
      </div>
      <p class="nvs-blurb">Controls for how your notes are displayed.</p>
      <div class="nvs-field">
        <div class="nvs-row"><span class="nvs-label">Text size</span><span class="nvs-val" id="nvs-text-val">${s.textSize}%</span></div>
        <input id="nvs-text" type="range" min="50" max="300" step="5" value="${s.textSize}">
        <div class="nvs-scale"><span>50%</span><span>175%</span><span>300%</span></div>
      </div>
      <div class="nvs-field">
        <div class="nvs-row"><span class="nvs-label">Content width</span><span class="nvs-val" id="nvs-width-val">${s.contentWidth}%</span></div>
        <input id="nvs-width" type="range" min="0" max="100" step="1" value="${s.contentWidth}">
        <div class="nvs-scale"><span>Narrow</span><span>${s.contentWidth}%</span><span>Full</span></div>
      </div>
      ${this._renderAuthorsSection()}
      <div class="nvs-actions">
        <button class="btn" id="nvs-reset">Reset</button>
        <button class="btn primary" id="nvs-done">Done</button>
      </div>`;
    document.body.appendChild(pop);
    // Position under the anchor button (right-aligned).
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth || 300, ph = pop.offsetHeight || 240;
    let left = r.right - pw, top = r.bottom + 6;
    if (left < 8) left = 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
    pop.style.left = left + 'px';
    pop.style.top  = top + 'px';
    const txt = pop.querySelector('#nvs-text');
    const wid = pop.querySelector('#nvs-width');
    const txtVal = pop.querySelector('#nvs-text-val');
    const widVal = pop.querySelector('#nvs-width-val');
    const widLabel = pop.querySelectorAll('.nvs-scale')[1].children[1];
    const apply = () => {
      const next = { textSize: +txt.value, contentWidth: +wid.value };
      txtVal.textContent = next.textSize + '%';
      widVal.textContent = next.contentWidth + '%';
      if (widLabel) widLabel.textContent = next.contentWidth + '%';
      this._saveViewSettings(next);
      this._applyViewSettings();
    };
    txt.addEventListener('input', apply);
    wid.addEventListener('input', apply);
    pop.querySelector('#nvs-reset').addEventListener('click', () => {
      txt.value = 110; wid.value = 73; apply();
    });

    // Author rows — "me" row edits color/name (and writes back to the
    // global identity via _getMe → localStorage). Other rows let the user
    // delete the entry from the legend (which doesn't unattribute the
    // existing per-line colors — those are baked into lineAuthors arrays).
    const meId = (typeof _getMe === 'function') ? _getMe().id : null;
    pop.querySelectorAll('.nvs-author-row').forEach(row => {
      const id = row.dataset.authorId;
      const colorInp = row.querySelector('.nvs-author-color');
      const nameInp  = row.querySelector('.nvs-author-name');
      const delBtn   = row.querySelector('.nvs-author-del');
      const writeBack = () => {
        if (!this._data.authors) this._data.authors = {};
        this._data.authors[id] = this._data.authors[id] || {};
        this._data.authors[id].color = colorInp.value;
        this._data.authors[id].name  = nameInp.value;
        // For "me", also update the global identity so other panels (and
        // future writes) use the new values.
        if (id === meId){
          try {
            const me = JSON.parse(localStorage.getItem('skt-me-v1') || '{}') || {};
            me.color = colorInp.value;
            me.name  = nameInp.value;
            localStorage.setItem('skt-me-v1', JSON.stringify(me));
          } catch(e){}
        }
        this._save();
        // Re-render the editor so existing colored lines pick up the new
        // palette immediately.
        if (this._body && !this._editing) this._refreshPreview();
      };
      colorInp.addEventListener('input', writeBack);
      if (id === meId) nameInp.addEventListener('change', writeBack);
      delBtn?.addEventListener('click', () => {
        if (!this._data.authors) return;
        delete this._data.authors[id];
        // Scrub orphan references. Any line still attributed to the removed
        // author would look up a now-missing legend entry and render as a
        // colorless "ghost" author. Null those entries so the lines fall back
        // to the unattributed style instead of dangling on a dead id.
        (this._data.items || []).forEach(it => {
          if (!Array.isArray(it.lineAuthors)) return;
          for (let i = 0; i < it.lineAuthors.length; i++){
            if (it.lineAuthors[i] === id) it.lineAuthors[i] = null;
          }
        });
        this._save();
        // Re-render the popover content so the row disappears immediately.
        const list = pop.querySelector('.nvs-authors-list');
        if (list) row.remove();
        if (this._body && !this._editing) this._refreshPreview();
      });
    });
    // close() also tears down the document outside-click listener. The old
    // code only removed it on the outside-click path, so closing via Close/Done
    // left a dangling capture-phase listener bound until the next stray click.
    const onOutside = (e) => { if (!pop.contains(e.target) && e.target !== anchor) close(); };
    const close = () => { pop.remove(); document.removeEventListener('mousedown', onOutside, true); };
    pop.querySelector('#nvs-close').addEventListener('click', close);
    pop.querySelector('#nvs-done').addEventListener('click', close);
    // Close when clicking outside.
    setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
  },

  // A character as an author: their name, and the colour they carry
  // elsewhere — the sheet colour they picked, else their class's — eased
  // toward the text colour so a dark one (the rogue's grey) stays readable.
  // Players can't write the author legend (it's DM-only in sync), so their
  // lines used to show on the DM's screen with no colour and no name.
  _pcAuthor(id){
    const pc = (state.party || []).find(p => p && p.id === id); if (!pc) return null;
    const c = pc.theme || (panelDefs.party && typeof panelDefs.party._classColor === 'function' ? panelDefs.party._classColor(pc) : '');
    return { name: pc.name, color: c ? 'color-mix(in srgb, ' + c + ' 72%, var(--text))' : '' };
  },
  _renderColored(file){
    const lines = (file.content || '').split('\n');
    const authorsMap = this._data.authors || {};
    // A player's note: lines nobody claimed are the owner's.
    const ownerAuthor = file.owner ? this._pcAuthor(file.owner) : null;
    // Pre-scan to flag lines that are inside fenced code blocks OR part of a
    // GFM table. Code blocks: between matching ``` lines (inclusive of fences).
    // Tables: a run of 2+ contiguous `|`-led lines where line 2 is a separator
    // row (|---|---|...). Flagged lines are still rendered as individual
    // .nl divs (so author-color + click-to-edit still work) but their HTML
    // contents come from a block-aware renderer.
    const flags = new Array(lines.length).fill(null);
    let inCode = false;
    for (let i = 0; i < lines.length; i++){
      const ln = lines[i];
      if (/^```/.test(ln.trim())){
        flags[i] = {type:'code-fence'};
        inCode = !inCode;
        continue;
      }
      if (inCode){ flags[i] = {type:'code-body'}; continue; }
      // Table detection: only kicks off on a header row followed by a separator.
      if (flags[i] == null && /^\s*\|.+\|\s*$/.test(ln) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i+1]||'')){
        // Find the run.
        let j = i;
        while (j < lines.length && /^\s*\|.+\|\s*$/.test(lines[j])) j++;
        flags[i]   = {type:'table-head'};
        flags[i+1] = {type:'table-sep'};
        for (let k = i+2; k < j; k++) flags[k] = {type:'table-row'};
        i = j - 1;
      }
    }
    const renderTableCell = c => '<td>'+_notesMdLine(c.trim())+'</td>';
    const renderTableHead = c => '<th>'+_notesMdLine(c.trim())+'</th>';
    const splitCells = ln => ln.replace(/^\s*\|/,'').replace(/\|\s*$/,'').split('|');
    // A run of numbered lines counts on from its first: "1. " typed on each
    // (the toolbar's numbered list) reads 1, 2, 3, as in Markdown.
    let olN = 0;
    return lines.map((line, i) => {
      const isOl = !flags[i] && /^\d+\.\s(.+)$/.test(line);
      olN = isOl ? (olN ? olN + 1 : (parseInt(line, 10) || 1)) : 0;
      const aId = file.lineAuthors && file.lineAuthors[i];
      const author = aId ? (authorsMap[aId] || this._pcAuthor(aId)) : ownerAuthor;
      const color = author && author.color ? author.color : '';
      const tip = author && author.name ? ' title="'+esc(author.name)+'"' : '';
      const styleAttr = color ? ' style="color:'+esc(color)+'"' : '';
      const flag = flags[i];
      let html;
      if (flag){
        if (flag.type === 'code-fence'){
          // Show the bare fence line; visually subtle so the user sees the block boundary.
          html = '<span class="md-code-fence">'+esc(line)+'</span>';
        } else if (flag.type === 'code-body'){
          html = '<pre class="md-code">'+esc(line || ' ')+'</pre>';
        } else if (flag.type === 'table-head'){
          html = '<table class="md-table"><thead><tr>'+splitCells(line).map(renderTableHead).join('')+'</tr></thead></table>';
        } else if (flag.type === 'table-sep'){
          html = '<span class="md-table-sep">'+esc(line)+'</span>';
        } else if (flag.type === 'table-row'){
          html = '<table class="md-table"><tbody><tr>'+splitCells(line).map(renderTableCell).join('')+'</tr></tbody></table>';
        }
      } else {
        html = _notesMdLine(line, olN) || '&nbsp;';
      }
      return '<div class="nl" data-line="'+i+'"'+styleAttr+tip+'>'+html+'</div>';
    }).join('');
  },

  _refreshPreview(){
    if (this._editing) return;
    const area = this._body && this._body.querySelector('#note-edit-area');
    if (!area) return;
    const sel = this._selected(); if (!sel) return;
    area.innerHTML = this._renderColored(sel);
  },

  _enterEdit(lineIdx){
    if (this._editing) return;
    const area = this._body && this._body.querySelector('#note-edit-area');
    if (!area) return;
    const file = this._selected();
    if (!file) return;
    this._editing = true;
    this._editingOriginal = file.content || '';
    area.innerHTML = '<textarea class="notes-textarea-2" id="note-textarea" spellcheck="true">'+esc(file.content||'')+'</textarea>';
    const ta = area.querySelector('#note-textarea');
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); ta.blur(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        // execCommand, not a value assignment, so Tab stays undoable — see
        // the note in _insert.
        try { document.execCommand('insertText', false, '  '); }
        catch(err){
          const s = ta.selectionStart;
          ta.value = ta.value.slice(0,s) + '  ' + ta.value.slice(s);
          ta.selectionStart = ta.selectionEnd = s + 2;
        }
      }
      if ((e.ctrlKey||e.metaKey) && !e.shiftKey) {
        if (e.key === 'b') { e.preventDefault(); this._insert(ta,'bold'); }
        if (e.key === 'i') { e.preventDefault(); this._insert(ta,'italic'); }
        if (e.key === 's') { e.preventDefault(); this._download(); }
      }
      // Ctrl+Z / Ctrl+Shift+Z are deliberately NOT intercepted. They used to
      // preventDefault and call the hand-rolled _undo, whose stack is only
      // ever pushed by the bold/italic/toolbar actions — so in a textarea full
      // of typed text the stack was empty, the handler returned silently, and
      // the browser's own perfectly good undo had already been suppressed.
      // Ctrl+Z in a note simply did nothing. Now that every programmatic edit
      // goes through execCommand, native undo covers typing and toolbar
      // inserts alike, so the right thing to do is get out of its way.
    });
    ta.addEventListener('blur', () => this._exitEdit());
    ta.focus();
    const lines = (file.content||'').split('\n');
    const idx = Math.max(0, Math.min(lineIdx, Math.max(0, lines.length-1)));
    let pos = 0; for (let i=0;i<idx;i++) pos += lines[i].length+1;
    try { ta.setSelectionRange(pos, pos); } catch(e){}
  },

  _exitEdit(){
    if (!this._editing) return;
    this._commitEditing();
    this._editing = false;
    this._editingOriginal = null;
    this._refreshPreview();
  },

  _commitEditing(){
    const ta = this._body && this._body.querySelector('#note-textarea');
    if (!ta) return;
    const file = this._selected();
    if (!file) return;
    const oldContent = this._editingOriginal != null ? this._editingOriginal : (file.content||'');
    const newContent = ta.value;
    if (newContent !== oldContent) {
      const me = _getMe();
      file.lineAuthors = _notesUpdateLineAuthors(oldContent, file.lineAuthors, newContent, me.id);
      file.content = newContent;
      this._pushActive(file);
    }
    this._save();
  },

  // Push a file to whichever sync adapter is active (debounced inside each
  // module). Centralized so every content mutation — commit, AND undo/redo
  // while not in edit mode — propagates to Dropbox / the vault, not just
  // localStorage.
  _pushActive(file){
    if (!file) return;
    if (this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured()) {
      window.dropboxSync.pushFile(file, this._data.items);
    } else if (window.notesSync && window.notesSync.isConnected()) {
      window.notesSync.pushFile(file, this._data.items);
    }
  },

  _insert(ta, act){
    const s = ta.selectionStart, end = ta.selectionEnd;
    const selected = ta.value.slice(s, end);
    // Insert through execCommand so the BROWSER's undo stack records the edit.
    // Assigning ta.value wipes that stack outright (verified: type, assign,
    // Ctrl+Z → the assignment survives because there is no history left), and
    // wiping it is what forced the hand-rolled _undoStacks into existence —
    // stacks that were only ever fed by these same insert actions, so plain
    // typing was never undoable at all. execCommand('insertText') is
    // deprecated but is the only supported way to make a programmatic edit
    // that native undo can reverse; the value fallback keeps the insert
    // working if an engine refuses it, at the cost of that one undo step.
    const put = (text, from, to) => {
      ta.focus();
      ta.setSelectionRange(from, to);
      let ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch(e){ ok = false; }
      if (!ok) ta.value = ta.value.slice(0, from) + text + ta.value.slice(to);
    };
    const wrap   = {bold:'**', italic:'_', strike:'~~', code:'`'}[act];
    const prefix = {h1:'# ', h2:'## ', h3:'### ', hr:'---', bullet:'- ', numlist:'1. ', indent:'  ', quote:'> '}[act];
    let newCursor = s;
    if (wrap) {
      const insert = wrap + (selected||'') + wrap;
      put(insert, s, end);
      newCursor = selected ? s + insert.length : s + wrap.length;
    } else if (prefix) {
      const lineStart = ta.value.lastIndexOf('\n', s-1) + 1;
      put(prefix, lineStart, lineStart);
      newCursor = s + prefix.length;
    } else if (act === 'codeblock') {
      // Wrap selection (or empty cursor) with triple-backtick fences on their
      // own lines. Insert a blank line inside if the selection was empty.
      const body = selected || '';
      const insert = '```\n' + (body || '') + (body ? '\n' : '') + '```\n';
      put(insert, s, end);
      newCursor = s + 4; // place caret on the empty line between the fences
    } else if (act === 'table') {
      // 3×3 GFM table template at the start of the current line.
      const lineStart = ta.value.lastIndexOf('\n', s-1) + 1;
      const template =
        '| Header 1 | Header 2 | Header 3 |\n'+
        '|----------|----------|----------|\n'+
        '| Row 1 c1 | Row 1 c2 | Row 1 c3 |\n'+
        '| Row 2 c1 | Row 2 c2 | Row 2 c3 |\n';
      put(template, lineStart, lineStart);
      newCursor = lineStart + 2; // first header cell
    }
    ta.focus();
    ta.setSelectionRange(newCursor, newCursor);
  },

  _wire(){
    const b = this._body; if (!b) return;

    // Tree row clicks (event delegation; ignore action-button clicks)
    b.querySelectorAll('.notes-tree-row').forEach(row => {
      row.addEventListener('click', e => {
        // If they clicked one of the row-action buttons, let those handlers take it
        if (e.target.closest('[data-act]') && e.target.closest('[data-act]') !== row) return;
        const act = row.dataset.act;
        const id  = row.dataset.id;
        if (act === 'toggle-folder') {
          const it = this._data.items.find(x => x.id === id);
          if (it) { it.expanded = !(it.expanded !== false); this._save(); this._render(); }
        } else if (act === 'select-file') {
          this._commitEditing();
          this._data.selectedId = id;
          this._save();
          this._render();
        }
      });
    });

    // Row-action buttons
    b.querySelectorAll('.notes-tree-row [data-act]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const act = btn.dataset.act;
        const id  = btn.dataset.id;
        if (act === 'rename') this._renamePrompt(id);
        else if (act === 'delete') this._deletePrompt(id);
        else if (act === 'add-file-in') this._addFile(id);
      });
    });

    // Top-level add buttons
    b.querySelector('[data-act="add-folder"]')?.addEventListener('click', e => { e.stopPropagation(); this._addFolder(null); });
    b.querySelector('[data-act="add-file"]')  ?.addEventListener('click', e => { e.stopPropagation(); this._addFile(null); });
    b.querySelector('[data-act="notes-sent"]')?.addEventListener('click', e => { e.stopPropagation(); this.showSent(true); });
    b.querySelector('[data-act="notes-send"]')?.addEventListener('click', e => { e.stopPropagation(); this._sendNote(this._selected()); });
    b.querySelector('[data-act="notes-fight"]')?.addEventListener('click', e => { e.stopPropagation(); this._fightFromNote(this._selected()); });

    // Conflict banner — opens the per-file resolve modal for the first
    // pending conflict. After resolution, fresh conflicts (if any remain)
    // surface via the onConflict subscription and re-render the banner.
    b.querySelector('[data-act="open-conflicts"]')?.addEventListener('click', () => this._openConflictResolver());

    // ── Drag-to-reorder / reparent ─────────────────────────────────────────
    // HTML5 drag-and-drop on tree rows. dragstart stamps the source id;
    // dragover highlights drop-before / drop-after / drop-into based on
    // cursor Y relative to the row midpoint (and on folders, top/bottom
    // 1/3 reorders while middle 1/3 reparents). drop applies the change.
    b.querySelectorAll('.notes-tree-row').forEach(row => {
      row.addEventListener('dragstart', e => {
        e.dataTransfer.setData('application/x-skt-note-id', row.dataset.id);
        e.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        b.querySelectorAll('.notes-tree-row').forEach(r => r.classList.remove('drop-before','drop-after','drop-into'));
      });
      row.addEventListener('dragover', e => {
        if (!e.dataTransfer.types.includes('application/x-skt-note-id')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const r = row.getBoundingClientRect();
        const y = e.clientY - r.top;
        const isFolder = row.classList.contains('notes-folder');
        row.classList.remove('drop-before','drop-after','drop-into');
        if (isFolder && y > r.height/3 && y < r.height*2/3){
          row.classList.add('drop-into');
        } else if (y < r.height/2){
          row.classList.add('drop-before');
        } else {
          row.classList.add('drop-after');
        }
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-before','drop-after','drop-into');
      });
      row.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        const fromId = e.dataTransfer.getData('application/x-skt-note-id');
        const toId   = row.dataset.id;
        if (!fromId || fromId === toId) return;
        const from = this._data.items.find(x => x.id === fromId);
        const to   = this._data.items.find(x => x.id === toId);
        if (!from || !to) return;
        // Reject moving a folder into its own descendant.
        if (from.type === 'folder' && this._isDescendant(toId, fromId)){
          if (typeof showToast === 'function') showToast("Can't move a folder into itself");
          row.classList.remove('drop-before','drop-after','drop-into');
          return;
        }
        const dropInto = row.classList.contains('drop-into');
        const dropBefore = row.classList.contains('drop-before');
        row.classList.remove('drop-before','drop-after','drop-into');

        // Capture the OLD Dropbox path BEFORE mutating `from.parent`. Once
        // the parent changes, _buildPath would walk the new tree and give
        // the new path — leaving the file stranded on Dropbox at its old
        // location, and the next poll would silently restore the move.
        // Folder moves are handled by Dropbox's move_v2 server-side with
        // all descendants, so we only need the top-level item's path.
        const isDropbox = this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured();
        const oldParent = from.parent;
        let oldPath = null;
        if (isDropbox && window.dropboxSync.buildPath){
          oldPath = window.dropboxSync.buildPath(from, this._data.items, from.type === 'folder' ? '' : '.md');
        }

        if (dropInto && to.type === 'folder'){
          // Move into folder. Place at the end of that folder's children.
          from.parent = to.id;
          to.expanded = true; // reveal the new contents
          this._reorderSiblings(to.id, from.id, /*end*/true);
        } else {
          // Reorder among siblings of `to`. Reparent to `to.parent` if
          // different, then insert before/after `to`.
          from.parent = to.parent;
          this._reorderSiblings(to.parent, from.id, /*end*/false, to.id, dropBefore);
        }
        this._save();
        this._render();

        // Sync the move to the remote. Two cases:
        //   • Parent CHANGED → path changed on Dropbox/disk; we need to
        //     move the file (Dropbox) or re-push and orphan the old (vault).
        //   • Parent DIDN'T change (pure within-folder reorder) → path is
        //     identical; no remote action needed. Tree position is a
        //     client-only concern that Dropbox doesn't care about.
        const parentChanged = (from.parent || null) !== (oldParent || null);
        if (!parentChanged) return;
        if (isDropbox && oldPath){
          const newPath = window.dropboxSync.buildPath(from, this._data.items, from.type === 'folder' ? '' : '.md');
          if (newPath && newPath !== oldPath){
            window.dropboxSync.movePath(oldPath, newPath);
          }
        } else {
          // Local vault path — notesSync has no move primitive, so
          // _syncAfter() re-pushes every file at its new path. This leaves
          // the old file orphaned at the old path on disk (separate audit
          // item); the user's INTENT (the move) at least lands correctly
          // at the new location.
          this._syncAfter();
        }
      });
    });

    // Wiki-link clicks: [[Note Name]] resolves to a note in this._data.items
    // (case-insensitive name match). Jumps to the target by selecting it.
    // Falls back to a toast if no matching note exists. Wired at the panel
    // level so the click handler survives editor re-renders.
    b.querySelectorAll('.note-wiki-link').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const target = (a.dataset.wikiTarget || '').trim();
      if (!target) return;
      const lc = target.toLowerCase();
      const hit = (this._data.items || []).find(it => it.type === 'file' && (it.name||'').toLowerCase() === lc);
      if (hit){
        this._commitEditing();
        this._data.selectedId = hit.id;
        this._save();
        this._render();
      } else if (typeof showToast === 'function'){
        showToast('No note named "' + target + '"');
      }
    }));

    // A monster on 5e.tools: its stat block here, as search pops one out
    // (+ Add to combat, + Add to encounter); not in the books, its page.
    b.querySelectorAll('.note-mon-link').forEach(a => a.addEventListener('click', e => {
      // (a player — a handout with one in it — gets the page, not the DM's stat block)
      const ent = document.body.classList.contains('player-mode') ? null : _notesMonsterEntry(a.dataset.mon, a.dataset.src);
      if (!ent || typeof popOutDetail !== 'function'){ a.target = '_blank'; a.rel = 'noopener noreferrer'; return; }
      e.preventDefault(); e.stopPropagation();
      popOutDetail(ent, { count: +a.dataset.n || 1 });
    }));
    b.querySelectorAll('.note-ext-link').forEach(a => a.addEventListener('click', e => e.stopPropagation()));

    // Editor area
    const area = b.querySelector('#note-edit-area');
    if (area) area.addEventListener('click', e => {
      if (this._editing) return;
      // Ignore clicks on wiki-links — their own handler dispatched first;
      // letting this fire would also flip the line into edit mode.
      if (e.target.closest('.note-wiki-link, a[href]')) return;
      const lineDiv = e.target.closest('.nl');
      const file = this._selected();
      const total = ((file && file.content) || '').split('\n').length;
      const lineIdx = lineDiv ? +lineDiv.dataset.line : Math.max(0, total - 1);
      this._enterEdit(lineIdx);
    });

    // File-name inline rename
    const titleInp = b.querySelector('.notes-file-title');
    if (titleInp) titleInp.addEventListener('change', e => {
      const file = this._selected(); if (!file) return;
      file.name = e.target.value.trim() || file.name;
      this._save(); this._render();
    });

    // Toolbar
    b.querySelectorAll('[data-nact]').forEach(btn => {
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const act = btn.dataset.nact;
        if (act === 'undo' || act === 'redo'){
          // While the editor is open the browser owns the history — every
          // edit path now goes through execCommand, so drive its undo rather
          // than the hand-rolled stacks, which no longer see the inserts.
          const openTa = b.querySelector('#note-textarea');
          if (openTa){
            openTa.focus();
            try { document.execCommand(act); } catch(e){}
          }
          // Nothing to do when the editor isn't open: undo history belongs to
          // the textarea, and there isn't one.
          return;
        }
        if (!this._editing) {
          const file = this._selected();
          const total = ((file && file.content) || '').split('\n').length;
          this._enterEdit(Math.max(0, total - 1));
        }
        const ta = b.querySelector('#note-textarea');
        if (ta) this._insert(ta, act);
      });
    });

    // Source-picker tiles (only present when _view === 'picker')
    b.querySelector('[data-act="src-dropbox"]')?.addEventListener('click', () => {
      if (!window.dropboxSync || !window.dropboxSync.isConfigured()){
        showToast('Dropbox not configured — paste a token in js/sync/dropbox-config.js');
        return;
      }
      this._initDropbox();
      this._view = 'dropbox';
      this._render();
    });
    b.querySelector('[data-act="src-local"]')?.addEventListener('click', async () => {
      if (!window.notesSync){ showToast('Notes sync unavailable'); return; }
      if (!window.notesSync.isSupported()){ showToast('Local Folder requires Chromium (Chrome/Edge/Opera)'); return; }
      let connected = window.notesSync.isConnected && window.notesSync.isConnected();
      if (!connected){
        connected = await window.notesSync.connect();
      }
      if (connected){
        // User explicitly opted into Local Folder — safe to start the
        // polling loop now (it may trigger an FS permission prompt, which
        // is expected at this point because they just clicked the tile).
        this._initLocalSync();
        try { await window.notesSync.fullSync(this._data, {force:true}); } catch(_){}
        this._view = 'local';
        this._render();
      }
    });
    // Back-to-picker arrow (only present in local view)
    b.querySelector('[data-act="back-to-picker"]')?.addEventListener('click', () => {
      this._commitEditing();
      this._view = 'picker';
      this._render();
    });

    // Manual sync (the ↻ button next to the gear). For the local vault this
    // is a normal pull. For Dropbox — now a backup mirror, not a live sync
    // source — this is the DELIBERATE disaster-recovery path: fullSync
    // merges the backup in and re-pushes local-only files. Day-to-day
    // cross-device sync happens via Firebase and never touches this.
    b.querySelector('[data-act="notes-refresh"]')?.addEventListener('click', async () => {
      const adapter = (this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured())
        ? window.dropboxSync
        : (window.notesSync && window.notesSync.isConnected() ? window.notesSync : null);
      if (!adapter){ showToast('No source connected'); return; }
      try {
        await adapter.fullSync(this._data, { force:true });
        this._render();
        showToast('Sync complete');
      } catch(e){ showToast('Sync failed'); }
    });

    // Settings popover (the ⚙ button next to refresh).
    b.querySelector('[data-act="notes-settings"]')?.addEventListener('click', e => {
      e.stopPropagation();
      this._openViewSettingsPopover(e.currentTarget);
    });

    // Toolbar collapse toggle — mirrors the battlemap's ▲/▾ tools button.
    // Persisted across sessions so a player who hates the toolbar can lose
    // it once and have it stay gone.
    b.querySelector('[data-act="notes-toggle-tree"]')?.addEventListener('click', () => {
      this._treeHidden = !this._treeHidden;
      try { localStorage.setItem('skt-notes-tree-hidden', this._treeHidden ? '1' : '0'); } catch(e){}
      this._render();
    });
    b.querySelector('[data-act="notes-toggle-toolbar"]')?.addEventListener('click', () => {
      this._toolbarHidden = !this._toolbarHidden;
      try { localStorage.setItem('skt-notes-toolbar-hidden', this._toolbarHidden ? '1' : '0'); } catch(e){}
      this._render();
    });

    // Download
    b.querySelector('#note-download')?.addEventListener('click', () => this._download());

    // Divider
    this._wireDivider();

    // Vault pill
    this._renderVaultPill();
  },

  _renderVaultPill(){
    const pill = this._body && this._body.querySelector('#notes-vault-pill');
    if (!pill) return;
    // Pick the adapter that matches the current view. Dropbox pill is
    // simpler since there's no "connect" step — it's configured or not.
    if (this._view === 'dropbox'){
      const ds = window.dropboxSync;
      if (!ds){ pill.style.display='none'; return; }
      const s = ds.getStatus();
      pill.style.display = '';
      if (!s.configured){
        pill.className = 'notes-vault-pill unsupported';
        pill.textContent = '⚠ No token';
        pill.title = 'Set accessToken in js/sync/dropbox-config.js';
        pill.onclick = null;
        return;
      }
      if (s.busy){
        pill.className = 'notes-vault-pill syncing';
        pill.textContent = '⟳ Syncing…';
        pill.title = ''; pill.onclick = null;
        return;
      }
      if (!s.connected){
        pill.className = 'notes-vault-pill disconnected';
        pill.textContent = '⚠ ' + (s.error || 'Disconnected');
        pill.title = s.error || 'Dropbox unreachable';
        pill.onclick = null;
        return;
      }
      pill.className = 'notes-vault-pill connected';
      pill.textContent = s.vaultName || 'Dropbox';
      const ago = s.lastSync ? Math.round((Date.now() - s.lastSync)/1000) : null;
      pill.title = ago != null ? ('Last synced '+ago+'s ago') : '';
      pill.onclick = null;
      return;
    }
    // Local-folder pill (original behavior, untouched)
    if (!window.notesSync) { pill.style.display='none'; return; }
    const s = window.notesSync.getStatus();
    pill.style.display = '';
    if (!s.supported) {
      pill.className = 'notes-vault-pill unsupported';
      pill.textContent = '⚠ Chromium only';
      pill.title = 'Vault sync requires Chrome / Edge / Opera';
      pill.onclick = null;
      return;
    }
    if (!s.connected) {
      pill.className = 'notes-vault-pill disconnected';
      pill.textContent = 'Connect vault…';
      pill.title = 'Connect an Obsidian vault folder';
      pill.onclick = async () => {
        const ok = await window.notesSync.connect();
        if (ok) {
          await window.notesSync.fullSync(this._data, { force: true });
          this._render();
        }
      };
      return;
    }
    if (s.needsPermission) {
      // Handle restored from IndexedDB but the readwrite grant lapsed on
      // reload. Don't pretend we're synced — make the user re-grant. The click
      // is a user gesture, so requestAccess() can actually open the dialog.
      pill.className = 'notes-vault-pill needs-permission';
      pill.textContent = '🔓 Grant vault access';
      pill.title = 'Folder permission lapsed after reload — click to re-grant access to ' + (s.vaultName || 'your vault');
      pill.onclick = async () => {
        const ok = await window.notesSync.requestAccess();
        if (ok) await window.notesSync.fullSync(this._data, { force: true });
        this._render();
      };
      return;
    }
    if (s.busy) {
      pill.className = 'notes-vault-pill syncing';
      pill.textContent = '⟳ Syncing…';
      pill.title = '';
      pill.onclick = null;
      return;
    }
    pill.className = 'notes-vault-pill connected';
    pill.textContent = '📂 ' + (s.vaultName || 'vault');
    const ago = s.lastSync ? Math.round((Date.now() - s.lastSync)/1000) : null;
    pill.title = ago != null ? ('Last synced '+ago+'s ago — click for options') : 'Click for options';
    pill.onclick = (e) => this._showVaultMenu(e.clientX, e.clientY);
  },

  // Open the conflict-resolution modal for the first pending sync conflict.
  // Shows both versions side-by-side with three resolve buttons and an
  // optional manual-merge text area. After resolving one, if more remain,
  // the user can click the banner again — the next one comes up.
  _openConflictResolver(){
    const c = (this._pendingConflicts || [])[0];
    if (!c) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:760px;max-width:96vw;max-height:90vh;display:flex;flex-direction:column">
      <h3 style="margin:0 0 4px">⚠ Sync conflict — "${esc(c.name)}"</h3>
      <p style="margin:0 0 12px;font-size:var(--fs-sm);color:var(--text-muted)">Both the app and the file on disk changed since the last sync. Pick which version wins, or merge by hand.</p>
      <div style="flex:1;overflow:hidden;display:grid;grid-template-columns:1fr 1fr;gap:10px;min-height:200px">
        <div style="display:flex;flex-direction:column;min-height:0">
          <div style="font-size:var(--fs-xs);color:var(--accent);font-weight:600;letter-spacing:.06em;text-transform:uppercase;margin-bottom:4px">📱 App version</div>
          <pre id="notes-conflict-app" style="flex:1;overflow:auto;background:var(--panel-2);border:1px solid var(--border);border-radius:5px;padding:10px;margin:0;font-size:var(--fs-sm);line-height:1.5;color:var(--text);white-space:pre-wrap;word-break:break-word">${esc(c.appContent || '')}</pre>
        </div>
        <div style="display:flex;flex-direction:column;min-height:0">
          <div style="font-size:var(--fs-xs);color:#9ad1ff;font-weight:600;letter-spacing:.06em;text-transform:uppercase;margin-bottom:4px">💾 Disk version</div>
          <pre id="notes-conflict-disk" style="flex:1;overflow:auto;background:var(--panel-2);border:1px solid var(--border);border-radius:5px;padding:10px;margin:0;font-size:var(--fs-sm);line-height:1.5;color:var(--text);white-space:pre-wrap;word-break:break-word">${esc(c.diskContent || '')}</pre>
        </div>
      </div>
      <details style="margin-top:8px;font-size:var(--fs-sm)">
        <summary style="cursor:pointer;color:var(--text-muted)">✎ Manual merge — edit a combined version</summary>
        <textarea id="notes-conflict-manual" style="width:100%;height:140px;margin-top:6px;background:var(--panel-2);border:1px solid var(--border);color:var(--text);border-radius:4px;padding:8px;font-size:var(--fs-sm);font-family:'Cascadia Code',Consolas,monospace;resize:vertical">${esc(c.appContent || '')}</textarea>
      </details>
      <div class="modal-actions" style="margin-top:12px">
        <button class="btn" id="notes-conflict-cancel">Decide later</button>
        <span style="flex:1"></span>
        <button class="btn" id="notes-conflict-disk-btn" title="Replace the app version with what's on disk">Use disk</button>
        <button class="btn" id="notes-conflict-app-btn" title="Overwrite disk with the app version">Use app</button>
        <button class="btn primary" id="notes-conflict-manual-btn" title="Use the manual-merge text (open the section below first)">Use merged</button>
      </div>
    </div>`;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.querySelector('#notes-conflict-cancel').addEventListener('click', close);
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

    const apply = async (choice) => {
      let opts = { data: this._data };
      if (choice === 'manual'){
        const v = backdrop.querySelector('#notes-conflict-manual').value;
        opts.manualContent = v;
      }
      const adapter = this._activeSync();
      if (adapter && typeof adapter.resolveConflict === 'function'){
        await adapter.resolveConflict(c.itemId, choice, opts);
      }
      this._save();
      this._render();
      close();
      if (typeof showToast === 'function') showToast('Conflict resolved');
    };
    backdrop.querySelector('#notes-conflict-app-btn').addEventListener('click', () => apply('app'));
    backdrop.querySelector('#notes-conflict-disk-btn').addEventListener('click', () => apply('disk'));
    backdrop.querySelector('#notes-conflict-manual-btn').addEventListener('click', () => apply('manual'));
  },

  _showVaultMenu(x, y){
    const items = [
      { label: '🔄 Sync now', onClick: async () => {
          await window.notesSync.fullSync(this._data, { force: true });
          this._render();
          showToast('Sync complete');
        }},
      { label: '📁 Switch vault…', onClick: async () => {
          // Disconnect first so the new directory picker doesn't try to
          // reconcile with the old handle's stored state. The user picks
          // a fresh folder; we then trigger a fullSync to populate it.
          await window.notesSync.disconnect();
          const ok = await window.notesSync.connect();
          if (ok){
            await window.notesSync.fullSync(this._data, { force: true });
            this._render();
          }
          this._renderVaultPill();
        }},
      { label: '🔌 Disconnect', onClick: async () => {
          await window.notesSync.disconnect();
          this._renderVaultPill();
        }},
    ];
    showContextMenu(x, y, items);
  },

  _wireDivider(){
    // Only the divider's mousedown is per-render (the element is rebuilt
    // every _render). Document-level mousemove/mouseup live on the panel
    // instance — attached once in mount(), removed in unmount(). The drag
    // state lives on this._dividerDrag so the document handlers can read it.
    const b = this._body;
    const divider = b.querySelector('#notes-divider');
    const tree = b.querySelector('.notes-tree');
    if (!divider || !tree) return;
    divider.addEventListener('mousedown', e => {
      e.preventDefault(); e.stopPropagation();
      this._dividerDrag = { sx: e.clientX, ow: tree.getBoundingClientRect().width };
      document.body.style.cursor = 'ew-resize';
    });
    // Restore persisted width
    try {
      const v = parseFloat(localStorage.getItem('skt-notes-treew'));
      if (!isNaN(v)) { tree.style.flex = `0 0 ${v}px`; tree.style.width = v + 'px'; }
    } catch(e){}
  },

  // ─── Tree mutations ───────────────────────────────────────────────────────

  _syncAfter(){
    // Tree mutations (add/rename/delete) need to push the new shape to the
    // active adapter — only one is in use at a time per the current _view.
    //
    // Dropbox path: pushFile each file individually so adds/renames go up
    // without triggering a destructive fullSync (which rebuilds items[]
    // from Dropbox truth and would clobber locally-added files that
    // haven't been uploaded yet). Folders are created implicitly when
    // their contained files upload.
    if (this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured()){
      const items = this._data.items || [];
      items.forEach(it => {
        if (it.type === 'file') window.dropboxSync.pushFile(it, items);
      });
      return;
    }
    if (window.notesSync && window.notesSync.isConnected()) {
      window.notesSync.fullSync(this._data, { force: true });
    }
  },

  _addFolder(parentId){
    showModal('New folder', [{id:'name', label:'Folder name', type:'text', value:'New Folder'}], 'Create').then(r => {
      if (!r || !r.name) return;
      const id = 'f_'+uid();
      this._data.items.push({id, type:'folder', name:r.name.trim(), parent:parentId, expanded:true});
      this._save(); this._render(); this._syncAfter();
    });
  },

  _addFile(parentId){
    showModal('New file', [{id:'name', label:'File name (without .md)', type:'text', value:'Session '+(1 + this._data.items.filter(i=>i.type==='file').length)}], 'Create').then(r => {
      if (!r || !r.name) return;
      const id = 'n_'+uid();
      this._data.items.push({id, type:'file', name:r.name.trim(), parent:parentId, content:'', lineAuthors:[]});
      this._data.selectedId = id;
      this._save(); this._render(); this._syncAfter();
    });
  },

  _renamePrompt(id){
    const it = this._data.items.find(x => x.id === id); if (!it) return;
    showModal('Rename '+it.type, [{id:'name', label:'Name', type:'text', value:it.name}], 'Save').then(r => {
      if (!r || !r.name) return;
      // Capture OLD Dropbox path before mutating the name — once renamed,
      // _buildPath would give the new path. Dropbox's move_v2 handles
      // folder moves with all descendants in one server-side call.
      let oldPath = null;
      const isDropbox = this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured();
      if (isDropbox && window.dropboxSync.buildPath){
        oldPath = window.dropboxSync.buildPath(it, this._data.items, it.type === 'folder' ? '' : '.md');
      }
      it.name = r.name.trim();
      this._save(); this._render();
      if (isDropbox && oldPath){
        const newPath = window.dropboxSync.buildPath(it, this._data.items, it.type === 'folder' ? '' : '.md');
        if (newPath && newPath !== oldPath) window.dropboxSync.movePath(oldPath, newPath);
      } else {
        this._syncAfter();
      }
    });
  },

  _deletePrompt(id){
    const it = this._data.items.find(x => x.id === id); if (!it) return;
    const isFolder = it.type === 'folder';
    // Count the cascade up front and say it. "Folder and ALL its contents"
    // read identically whether the folder held nothing or forty sessions of
    // notes, on an action with no undo — the tree has no history, only file
    // content does.
    let desc;
    if (!isFolder) desc = 'File';
    else {
      const doomed = new Set([id]);
      for (let grew = true; grew; ){
        grew = false;
        this._data.items.forEach(x => {
          if (x.parent && doomed.has(x.parent) && !doomed.has(x.id)){ doomed.add(x.id); grew = true; }
        });
      }
      const files   = this._data.items.filter(x => doomed.has(x.id) && x.id !== id && x.type === 'file').length;
      const folders = this._data.items.filter(x => doomed.has(x.id) && x.id !== id && x.type === 'folder').length;
      const parts = [];
      if (files)   parts.push(files + ' note' + (files === 1 ? '' : 's'));
      if (folders) parts.push(folders + ' subfolder' + (folders === 1 ? '' : 's'));
      desc = parts.length ? ('Folder and ' + parts.join(' and ')) : 'Empty folder';
    }
    showModal('Delete '+desc+'?', [], 'Delete '+it.name).then(r => {
      if (!r) return;
      // Compute the Dropbox path BEFORE mutating items[] — once the item
      // (and its parent chain) is removed, _buildPath can't walk it.
      // Folder deletes cascade server-side, so we only need the top-level
      // item's path.
      let dropboxPath = null;
      const isDropbox = this._view === 'dropbox' && window.dropboxSync && window.dropboxSync.isConfigured();
      if (isDropbox && window.dropboxSync.buildPath){
        dropboxPath = window.dropboxSync.buildPath(it, this._data.items, isFolder ? '' : '.md');
      }
      const toDelete = new Set([id]);
      if (isFolder) {
        // BFS through children
        let added = true;
        while (added) {
          added = false;
          this._data.items.forEach(x => {
            if (x.parent && toDelete.has(x.parent) && !toDelete.has(x.id)) {
              toDelete.add(x.id); added = true;
            }
          });
        }
      }
      this._data.items = this._data.items.filter(x => !toDelete.has(x.id));
      if (toDelete.has(this._data.selectedId)) {
        this._data.selectedId = this._data.items.find(x => x.type==='file')?.id || null;
      }
      this._save(); this._render();
      if (isDropbox && dropboxPath){
        window.dropboxSync.deletePath(dropboxPath);
      } else {
        this._syncAfter();
      }
    });
  },

  _download(){
    const file = this._selected(); if (!file) return;
    const blob = new Blob([file.content || ''], {type:'text/plain'});
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), {href:url, download:(file.name||'notes')+'.md'});
    a.click(); URL.revokeObjectURL(url);
    showToast('Saved: '+(file.name||'notes')+'.md');
  },
});
