// The supervision workspace: everything shown once a guide has been read.
// It renders what the controller's queries return and turns clicks into
// controller commands — it holds no domain rules. Wording comes from
// words.js; who-decided-what comes from controller.getGraph().

import {
  typeWord,
  fieldWord,
  headline,
  linkSentence,
  flagSentences,
  standingWord,
  decisionTally,
  decisionWord,
  suggestTitle,
  plural,
  eventDateNote,
  dayWord,
  flightWords,
  arrivalReasons,
  arrivalStandingWord,
  arrivalsSummary,
  afterWord,
  kindWord,
  itemWords,
  inventoryReasons,
  inventoryStandingWord,
  inventorySummary,
} from './words.js';

const $ = (id) => document.getElementById(id);

// Small DOM builder: h('p', {class: 'note'}, 'text', child, …)
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

// Hands the whole run to the browser as a file. The phone app opens this file.
export function downloadRun(exported) {
  const name = `party-commander-run-${exported.source.sourceId}.json`;
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
  return name;
}

// A guide passage with the record's values highlighted.
function passageNode(passage) {
  const node = h('p', { class: 'passage' });
  const spans = [...(passage.marks ?? [])].sort((a, b) => a.start - b.start);
  let at = 0;
  for (const span of spans) {
    if (span.end <= at) continue;
    const start = Math.max(span.start, at);
    if (start > at) node.append(passage.text.slice(at, start));
    node.append(h('mark', {}, passage.text.slice(start, span.end)));
    at = span.end;
  }
  node.append(passage.text.slice(at));
  return node;
}

export function createWorkspace({ controller, isSample, onStartOver, onRulesChanged = () => {} }) {
  let deckIndex = 0;
  let fixing = null; // id of the record being edited in Review
  let inspector = null; // {recordId, fixing} | {gap}
  let lastDecided = null; // recordId the toast's Undo takes back
  let arrivalFixing = null; // id of the arrival whose fix form is open
  let inventoryFixing = null; // id of the inventory line whose fix form is open

  const lightClass = (st) =>
    st.standing === 'waiting'
      ? st.waitingOn?.length && !st.needsRuling
        ? 'tied'
        : 'wait'
      : st.standing === 'out'
        ? 'out'
        : st.by === 'you'
          ? 'you'
          : 'ai';

  const toneClass = (st) => (st.standing === 'waiting' ? 'wait' : st.standing === 'out' ? 'out' : st.by === 'you' ? 'you' : 'ai');

  function snapshot() {
    const state = controller.getState();
    const graph = controller.getGraph();
    const byId = new Map([...state.entities, ...state.relationships].map((r) => [r.id, r]));
    const entityById = (id) => byId.get(id);
    const nameOf = (record) => (record.kind ? linkSentence(record, entityById) : headline(record));
    // what still needs a ruling, in guide order: doubtful first, set-aside after
    const waiting = state.queue
      .filter((q) => q.decision === null && (q.route === 'review' || q.route === 'hold'))
      .sort((a, b) => (a.route === b.route ? 0 : a.route === 'review' ? -1 : 1))
      .map((q) => byId.get(q.recordId));
    return { state, graph, byId, entityById, nameOf, waiting };
  }

  // ---------- commands ----------

  // undoId: the record the toast's Undo takes back, or a list of them.
  function say(text, undoId = null) {
    lastDecided = undoId;
    $('toast-text').textContent = text;
    $('toast-undo').hidden = undoId === null;
    $('toast').hidden = false;
  }

  function command(action, recordId, patch) {
    const before = snapshot();
    const record = before.byId.get(recordId);
    const name = record ? before.nameOf(record) : '';
    let result;
    if (action === 'approve') result = controller.approveRecord(recordId);
    else if (action === 'hold') result = controller.holdRecord(recordId);
    else if (action === 'fix') result = controller.correctRecord(recordId, patch);
    else if (action === 'reopen') result = controller.reopenRecord(recordId);
    if (!result.ok) return result;

    const afterSnap = snapshot();
    const moved = afterSnap.graph.counts.relationships.in - before.graph.counts.relationships.in;
    const linkNote =
      moved > 0
        ? ` ${plural(moved, 'link')} that ${moved === 1 ? 'was' : 'were'} waiting on it ${moved === 1 ? 'is' : 'are'} now in.`
        : moved < 0
          ? ` ${plural(-moved, 'link')} ${moved === -1 ? 'goes' : 'go'} out with it.`
          : '';
    const nowName = afterSnap.byId.has(recordId) ? afterSnap.nameOf(afterSnap.byId.get(recordId)) : name;
    if (action === 'reopen') say(`Decision taken back: ${name}.`);
    else say(`${{ approve: 'Approved', hold: 'Held back', fix: 'Fixed' }[action]}: ${nowName}.${linkNote}`, recordId);
    return result;
  }

  $('toast-undo').addEventListener('click', () => {
    if (!lastDecided) return;
    if (Array.isArray(lastDecided)) {
      for (const id of lastDecided) controller.reopenRecord(id);
      say(`Decisions taken back: ${plural(lastDecided.length, 'time')} back in the schedule.`);
    } else command('reopen', lastDecided);
    fixing = null;
    render();
  });

  // ---------- the record card (deck and inspector share it) ----------

  function recordCard(record, snap, { editing, onSubmit }) {
    const st = snap.graph.standing[record.id];
    const tone = toneClass(st);
    const card = h('div', { class: `card ${tone}` });

    card.append(
      h(
        'div',
        { class: 'card-top' },
        h('span', { class: 'card-kind' }, record.kind ? 'Link between two records' : typeWord(record.type)),
        h('span', { class: `status ${tone}` }, h('span', { class: `light ${lightClass(st)}` }), standingWord(st, record)),
      ),
      h('div', { class: 'card-title' }, snap.nameOf(record) || '(no value)'),
    );

    // why it is where it is
    const why = h('div', { class: `why ${tone}` });
    if (record.decision) {
      const at = new Date(record.decision.decidedAt);
      const when = Number.isNaN(at.getTime()) ? '' : ` at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      why.append(h('p', {}, `You ${decisionWord(record.decision.decision)} this${when}.`));
    } else {
      if (st.blockedBy.length) {
        why.append(h('p', {}, `This link is out because you held back ${st.blockedBy.map((id) => headline(snap.entityById(id)) || 'a record').join(' and ')}.`));
      } else if (st.waitingOn.length && st.needsRuling) {
        why.append(h('p', {}, `This link needs your decision, and it also waits on ${st.waitingOn.map((id) => headline(snap.entityById(id))).join(' and ')}: it counts only once both are approved.`));
      } else if (st.waitingOn.length) {
        why.append(h('p', {}, `This link will be filed as soon as you approve ${st.waitingOn.map((id) => headline(snap.entityById(id))).join(' and ')}. Nothing else is needed from you.`));
      }
      for (const sentence of flagSentences(record)) why.append(h('p', {}, sentence));
      // shown, not hidden: this record came from a retry after a malformed answer
      const stage = record.kind ? 'relate' : 'extract';
      const trace = snap.state.chunks
        .find((c) => c.id === record.provenance?.chunkId)
        ?.stageTrace?.find((t) => t.stage === stage);
      if (trace?.attempts > 1) {
        why.append(h('p', {}, 'The AI’s first answer for this entry did not fit the required format. This comes from its second try.'));
      }
    }
    if (why.childNodes.length) card.append(why);

    const cols = h('div', { class: 'card-cols' });

    // left: the drafted values
    if (!record.kind) {
      const table = h('table', { class: 'fields' });
      const ungrounded = record.grounding?.ungrounded ?? [];
      for (const [key, value] of Object.entries(record.fields)) {
        const cell = h('td');
        if (editing) {
          const input = h('input', { value, dataset: { field: key }, 'aria-label': fieldWord(key) });
          cell.append(input);
          const cut = record.grounding?.cutShort;
          if (!record.decision && cut?.field === key) {
            cell.append(
              h(
                'button',
                {
                  type: 'button',
                  class: 'link use-guide',
                  onclick: () => {
                    input.value = cut.suggestion;
                    input.focus();
                  },
                },
                `Use the guide’s wording: “${cut.suggestion}”`,
              ),
            );
          }
        } else {
          cell.append(String(value));
          if (record.originalFields && record.originalFields[key] !== value) {
            cell.append(h('span', { class: 'was' }, `The AI drafted: ${record.originalFields[key] ?? '(nothing)'}`));
          }
          if (!record.decision && ungrounded.includes(key)) {
            cell.append(h('span', { class: 'missing' }, 'Not found in the guide'));
          }
          for (const other of record.conflicts?.[key] ?? []) {
            cell.append(h('span', { class: 'missing' }, `The guide also says: ${other}`));
          }
        }
        table.append(h('tr', {}, h('th', { scope: 'row' }, fieldWord(key)), cell));
      }
      cols.append(h('div', {}, h('h3', {}, editing ? 'Fix what the AI drafted' : 'What the AI drafted'), table));
    } else {
      const ends = [record.from, record.to].map((id) => snap.entityById(id)).filter(Boolean);
      cols.append(
        h(
          'div',
          {},
          h('h3', {}, 'The two records it joins'),
          h(
            'div',
            { class: 'book-list' },
            ends.map((e) => chip(e, snap)),
          ),
        ),
      );
    }

    // right: where it came from
    const passages = controller.getRecordSources(record.id);
    cols.append(
      h(
        'div',
        {},
        h('h3', {}, passages.length > 1 ? `From the guide, in ${passages.length} places` : 'From the guide'),
        h(
          'div',
          { class: 'passages' },
          passages.map((p) => h('figure', {}, passageNode(p))),
        ),
      ),
    );
    card.append(cols);

    // which links ride on this decision
    if (!record.kind && st.standing !== 'in') {
      const riding = snap.state.relationships.filter((r) => r.from === record.id || r.to === record.id);
      if (riding.length) {
        card.append(
          h(
            'div',
            { class: 'affects' },
            st.standing === 'waiting' ? 'Your decision here also settles:' : 'Out with it:',
            h('ul', {}, riding.map((r) => h('li', {}, linkSentence(r, snap.entityById)))),
          ),
        );
      }
    }

    if (editing) {
      const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
      card.append(error);
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.matches('input')) {
          event.preventDefault();
          onSubmit(card, error);
        }
      });
      card.showError = (text) => {
        error.textContent = text;
        error.hidden = false;
      };
    }
    return card;
  }

  function collectPatch(card) {
    const patch = {};
    for (const input of card.querySelectorAll('.fields input')) patch[input.dataset.field] = input.value;
    return patch;
  }

  function button(text, className, onClick, key) {
    const node = h('button', { class: className, type: 'button', onclick: onClick }, text);
    if (key) node.append(h('kbd', { 'aria-hidden': 'true' }, key));
    return node;
  }

  function saveFix(record, card, done) {
    const result = command('fix', record.id, collectPatch(card));
    if (!result.ok) {
      const text = result.errors ? result.errors.map((e) => e.message).join('; ') : result.error;
      card.showError(`That can't be saved: ${text}`);
      return;
    }
    done();
  }

  // ---------- 1 · what waits for you ----------

  // Times that are not sessions are held back, so they leave the gap list,
  // the spreadsheet and the phone. Undo puts them all back.
  function leaveOff(gaps) {
    const held = gaps.filter((gap) => controller.holdRecord(gap.id).ok);
    if (held.length === 0) say('Nothing was left off: the schedule could not be changed.');
    else if (held.length === 1) say(`Left off the schedule: ${held[0].time.text}.`, held[0].id);
    else say(`Left ${plural(held.length, 'time')} off the schedule.`, held.map((gap) => gap.id));
    render();
  }

  function renderDecide(snap, logisticsWaiting) {
    const { waiting, graph, state } = snap;
    const deck = $('deck');
    // A change in another section may redraw Review. Keep unsaved fields
    // only if we are still editing the exact same record.
    const draft = fixing && deck.dataset.record === fixing ? collectPatch(deck) : null;
    if (fixing) {
      const index = waiting.findIndex((r) => r.id === fixing);
      if (index < 0) fixing = null;
      else deckIndex = index;
    }
    deck.replaceChildren();
    const decided = [...state.entities, ...state.relationships].filter((r) => r.decision);

    if (waiting.length === 0) {
      $('deck-position').textContent = '';
      $('decide-sub').textContent = '';
      const counts = graph.counts.entities;
      // A gap a person left off the schedule no longer needs them.
      const gaps = controller.getRunOfShow().rows.filter((r) => r.kind === 'gap' && r.standing !== 'out');
      $('decide-title').textContent = gaps.length
        ? `No records are waiting. ${plural(gaps.length, 'gap')} in the schedule ${gaps.length === 1 ? 'needs' : 'need'} you`
        : 'Nothing is waiting for you';
      const done = h('div', { class: 'done' });
      if (gaps.length) {
        done.append(
          h('p', { class: 'note' }, 'Each is a time in the guide with no session drafted from it. Add the session if one was missed; if the time is only a mention (opening hours, a shuttle, an index entry), leave it off and it stays off the phone too.'),
        );
      }
      for (const gap of gaps) {
        done.append(
          h(
            'p',
            {},
            h('strong', {}, `${gap.day && !/[a-z]{3}/i.test(gap.time.text.replace(/\b[ap]\.?m\b/gi, '')) ? `${dayWord(gap.day)}, ` : ''}${gap.time.text}: the AI drafted no session. `),
            `The guide says “${gap.sourceText.split('\n')[0]}”. `,
            h('button', { type: 'button', class: 'link', onclick: () => openAdd(gap) }, 'Add the session yourself'),
            ' · ',
            h('button', { type: 'button', class: 'link', onclick: () => leaveOff([gap]) }, 'Not a session'),
          ),
        );
      }
      if (gaps.length > 1) {
        done.append(
          h('p', {}, h('button', { type: 'button', onclick: () => leaveOff(gaps) }, `None of these are sessions: leave all ${gaps.length} off`)),
        );
      }
      done.append(
        h('p', {}, `Every record in this guide was either filed by the AI inside the limits you set (${counts.byAI}) or decided by you (${counts.byYou + counts.out}).`),
      );
      if (decided.length) done.append(h('p', {}, `Your decisions: ${decisionTally(decided)}. Open a record to take a decision back.`));
      done.append(h('p', { class: 'note' }, 'You can still compare the AI’s work with the original guide in Sources.'));
      if (logisticsWaiting) {
        done.append(h('p', { class: 'note' }, `Logistics still has ${plural(logisticsWaiting, 'item')} to review.`));
        if (!gaps.length) $('decide-title').textContent = 'Schedule review complete';
      }
      const schedule = button('View run of show', 'primary', () => showPanel('show'));
      done.append(h('div', { class: 'actions' }, schedule, button('Check sources', 'quiet', () => showPanel('check'))));
      deck.append(done);
      return;
    }

    deckIndex = Math.min(deckIndex, waiting.length - 1);
    const record = waiting[deckIndex];
    deck.dataset.record = record.id;
    const links = waiting.filter((r) => r.kind).length;
    const what = [
      waiting.length - links ? plural(waiting.length - links, 'record') : null,
      links ? plural(links, 'link') : null,
    ].filter(Boolean);
    $('decide-title').textContent = `${what.join(' and ')} ${waiting.length === 1 ? 'is' : 'are'} waiting for you`;
    $('deck-position').textContent = `Showing ${deckIndex + 1} of ${waiting.length}`;
    $('decide-sub').textContent = state.config.reviewEverything
      ? 'You chose to check every record yourself. Compare each one with the guide text beside it.'
      : '';

    const card = recordCard(record, snap, {
      editing: Boolean(fixing),
      onSubmit: (c) => saveFix(record, c, afterDeckDecision),
    });
    const actions = h('div', { class: 'actions' });
    if (fixing) {
      actions.append(
        button('Save the fix', 'fix', () => saveFix(record, card, afterDeckDecision)),
        button('Cancel', 'quiet', () => {
          fixing = null;
          render();
        }),
      );
    } else {
      actions.append(
        ...[
          button('Approve', 'approve', () => decide('approve'), 'A'),
          record.kind ? null : button('Fix it', 'fix', () => decide('fix'), 'F'),
          button('Hold back', 'hold', () => decide('hold'), 'H'),
          waiting.length > 1 ? button('Skip for now', 'quiet', () => decide('skip'), 'S') : null,
        ].filter(Boolean),
      );
    }
    card.append(actions);
    deck.append(card);
    if (fixing && draft) {
      for (const input of card.querySelectorAll('.fields input')) {
        if (Object.hasOwn(draft, input.dataset.field)) input.value = draft[input.dataset.field];
      }
    }
    if (fixing && !$('decide').hidden) card.querySelector('input')?.focus();
  }

  function afterDeckDecision() {
    fixing = null;
    render();
    focusDecision();
  }

  function focusDecision() {
    const title = $('decide-title');
    title.focus({ preventScroll: true });
    if (title.getBoundingClientRect().top < $('guide-nav').getBoundingClientRect().bottom) {
      scrollToSectionStart();
    }
  }

  function decide(action) {
    const { waiting } = snapshot();
    if (waiting.length === 0) return;
    const record = waiting[Math.min(deckIndex, waiting.length - 1)];
    if (action === 'skip') {
      deckIndex = (deckIndex + 1) % waiting.length;
      afterDeckDecision();
      return;
    }
    if (action === 'fix') {
      if (record.kind) return;
      fixing = record.id;
      render();
      return;
    }
    command(action, record.id);
    afterDeckDecision();
  }

  document.addEventListener('keydown', (event) => {
    if ($('workspace').hidden || $('decide').hidden || $('inspector').open || fixing) return;
    if (event.target.closest('#more, #all-records, #guide-nav, #toast, #issues-block')) return;
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest('input, textarea, select, summary, [contenteditable], #arrivals, #inventory')) return;
    const action = { a: 'approve', f: 'fix', h: 'hold', s: 'skip' }[event.key.toLowerCase()];
    if (!action) return;
    event.preventDefault();
    decide(action);
  });

  // Navigation only changes visibility. An unfinished edit survives a trip
  // to the schedule or the source guide.
  // A stuck nav already reports itself at the top even halfway down a
  // long guide. Use the end of the non-sticky event header as the anchor.
  function scrollToSectionStart() {
    const offset = document.querySelector('#workspace .context').getBoundingClientRect().bottom;
    if (offset < 0) window.scrollBy({ top: offset, behavior: 'instant' });
  }

  function showPanel(id, moveFocus = true) {
    for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.id !== id;
    for (const control of $('guide-nav').querySelectorAll('[data-view]')) {
      if (control.dataset.view === id) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    }
    if (id === 'check') renderBook(snapshot());
    if (moveFocus) {
      const panel = $(id);
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
      scrollToSectionStart();
    }
  }

  $('workspace').addEventListener('click', (event) => {
    const control = event.target.closest('button[data-view]');
    if (control) showPanel(control.dataset.view);
  });
  $('jump-inventory').addEventListener('click', () => {
    $('inventory-title').focus({ preventScroll: true });
    $('inventory-title').scrollIntoView({ block: 'start' });
  });
  $('toast-close').addEventListener('click', () => { $('toast').hidden = true; });

  // The bar has at most four segments, whatever the size of the guide.
  // The individual buttons are built only when someone asks for the list.
  function renderRecords(snap) {
    const { state, graph } = snap;
    const r = graph.counts.relationships;
    $('link-counts').textContent = `${plural(r.total, 'link')} between records · ${r.in} in · ${r.waiting} waiting · ${r.out} out`;
    $('lights').replaceChildren(...[...state.entities, ...state.relationships].map((record) => chip(record, snap)));
  }

  $('toggle-records').addEventListener('click', () => {
    const open = $('all-records').hidden;
    $('all-records').hidden = !open;
    $('toggle-records').setAttribute('aria-expanded', String(open));
    if (open) renderRecords(snapshot());
    else $('lights').replaceChildren();
  });

  function renderTally(snap) {
    const e = snap.graph.counts.entities;
    const groups = [
      ['ai', e.byAI, 'AI filed'],
      ['you', e.byYou, 'you decided'],
      ['out', e.out, 'held back'],
      ['wait', e.waiting, 'waiting'],
    ].filter(([, n]) => n);
    $('tally-bar').replaceChildren(...groups.map(([tone, n]) => {
      const bar = h('span', { class: `light ${tone}` });
      bar.style.flexGrow = n;
      return bar;
    }));
    $('tally-counts').replaceChildren(...groups.map(([tone, n, label]) =>
      h('span', {}, h('span', { class: `light ${tone}` }), h('strong', {}, String(n)), label),
    ));
    if (!$('all-records').hidden) renderRecords(snap);
  }

  // ---------- 2 · the run of show ----------

  function cellButton(part, snap, extra) {
    if (!part) return h('span', { class: 'note' }, '—');
    const record = snap.byId.get(part.recordId);
    const st = { standing: part.standing, by: part.by, waitingOn: [], blockedBy: [] };
    const tone = toneClass(st);
    const node = h('button', { type: 'button', class: `cellbtn ${tone}`, onclick: () => openInspector(part.recordId) }, part.text);
    if (extra) node.append(extra);
    if (tone === 'wait') node.append(h('small', {}, 'Waiting for you'));
    if (tone === 'you') node.append(h('small', {}, standingWord(st, record)));
    if (tone === 'out') node.append(h('small', {}, 'held back'));
    return node;
  }

  function renderShow(snap, arrivalsWaiting, inventoryWaiting) {
    const { rows, others } = controller.getRunOfShow();
    const table = $('ros');
    table.replaceChildren(
      h('thead', {}, h('tr', {}, ...['Time', 'Session', 'Place', 'People'].map((t) => h('th', { scope: 'col' }, t)))),
    );
    const body = h('tbody');
    const byDay = rows.some((row) => row.day);
    let lastDay;
    for (const row of rows) {
      if (byDay && row.day !== lastDay) {
        lastDay = row.day;
        body.append(h('tr', { class: 'dayrow' }, h('th', { colspan: '4', scope: 'colgroup' }, row.day ? dayWord(row.day) : 'Day not known')));
      }
      if (row.kind === 'gap' && row.standing === 'out') {
        body.append(
          h(
            'tr',
            { class: 'rowout' },
            h('td', { class: 'time' }, cellButton(row.time, snap)),
            h('td', {}, h('span', { class: 'note' }, `Left off the schedule: “${row.sourceText.split('\n')[0]}”`)),
            h('td', {}, cellButton(row.place, snap)),
            h('td', {}, h('span', { class: 'note' }, '—')),
          ),
        );
        continue;
      }
      if (row.kind === 'gap') {
        body.append(
          h(
            'tr',
            { class: 'gap' },
            h('td', { class: 'time' }, cellButton(row.time, snap)),
            h(
              'td',
              {},
              h('span', { class: 'book-note warn' }, 'The AI drafted no session here.'),
              h('div', { class: 'note' }, `The guide says: “${row.sourceText.split('\n')[0]}”`),
              h('button', { type: 'button', class: 'link', onclick: () => openAdd(row) }, 'Add the session yourself'),
              ' · ',
              h('button', { type: 'button', class: 'link', onclick: () => leaveOff([row]) }, 'Not a session'),
            ),
            h('td', {}, cellButton(row.place, snap)),
            h('td', {}, h('span', { class: 'note' }, '—')),
          ),
        );
        continue;
      }
      const title = cellButton(row.title, snap);
      title.classList.add('session-title');
      body.append(
        h(
          'tr',
          { class: row.standing === 'out' ? 'rowout' : '' },
          h('td', { class: 'time' }, cellButton(row.time, snap)),
          h('td', {}, title),
          h('td', {}, cellButton(row.place, snap)),
          h(
            'td',
            {},
            row.people.length
              ? h(
                  'div',
                  { class: 'people' },
                  row.people.map((p) =>
                    p.org
                      ? h('div', { class: 'person' }, cellButton({ text: p.name, recordId: p.recordId, standing: p.standing, by: p.by }, snap), cellButton(p.org, snap))
                      : cellButton({ text: p.affiliation ? `${p.name}, ${p.affiliation}` : p.name, recordId: p.recordId, standing: p.standing, by: p.by }, snap),
                  ),
                )
              : h('span', { class: 'note' }, '—'),
          ),
        ),
      );
    }
    if (rows.length === 0) {
      body.append(h('tr', {}, h('td', { colspan: '4', class: 'note' }, 'No sessions were drafted from this guide.')));
    }
    table.append(body);

    $('show-sub').textContent =
      snap.waiting.length > 0
        ? 'The schedule the records add up to so far. Anything in amber is not settled until you decide.'
        : 'The schedule the records add up to. Nothing in it is waiting on a decision. Select anything to see where it came from.';

    const otherNode = $('ros-others');
    otherNode.replaceChildren();
    if (others.length) {
      otherNode.append(
        h('span', {}, 'Also on file, not tied to a session:'),
        h('div', { class: 'book-list' }, others.map((o) => chip(snap.byId.get(o.recordId), snap))),
      );
    }

    const gaps = rows.filter((r) => r.kind === 'gap' && r.standing !== 'out').length;
    const notes = [];
    if (snap.waiting.length) notes.push('The Notes column flags unsettled schedule details');
    if (gaps) notes.push(`${plural(gaps, 'gap')} will be marked`);
    $('download-note').textContent = notes.length ? `${notes.join('; ')}.` : 'Opens in Excel, Numbers or Google Sheets.';

    const event = snap.state.event;
    if (document.activeElement !== $('event-date')) $('event-date').value = event.date ?? '';
    $('event-date-note').textContent = eventDateNote(event);
    const unsettled = [
      gaps ? plural(gaps, 'gap') : '',
      snap.waiting.length ? plural(snap.waiting.length, 'guide decision') : '',
      arrivalsWaiting ? plural(arrivalsWaiting, 'arrival') : '',
      inventoryWaiting ? plural(inventoryWaiting, 'inventory item') : '',
    ].filter(Boolean);
    const waitingList = unsettled.length > 2 ? `${unsettled.slice(0, -1).join(', ')} and ${unsettled.at(-1)}` : unsettled.join(' and ');
    $('download-phone-note').textContent = unsettled.length
      ? `The phone will flag unresolved details (${waitingList}).`
      : 'Open this file in the Party Commander phone app.';
  }

  $('event-date').addEventListener('change', () => {
    const result = controller.setEventDate($('event-date').value);
    if (!result.ok) {
      // put back what the run holds, so the field never shows a date the
      // download does not carry
      $('event-date').value = controller.getState().event.date ?? '';
      say(`The date was not changed: ${result.error}.`);
    }
    render();
  });

  $('download-phone').addEventListener('click', () => {
    const name = downloadRun(controller.exportRun());
    say(`Guide downloaded as ${name}.`);
  });

  $('download-ros').addEventListener('click', () => {
    const blob = new Blob([controller.getRunOfShowCSV()], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'run-of-show.csv' });
    a.click();
    URL.revokeObjectURL(a.href);
    say('Run of show downloaded as run-of-show.csv.');
  });

  // ---------- arrivals (the flight manifest) ----------

  // Keyboard focus goes back into the row that was acted on, so the next
  // key press does not land on the page behind it.
  function focusArrival(id, selector = 'button') {
    document.querySelector(`#arrivals-table tr[data-arrival="${CSS.escape(id)}"] ${selector}`)?.focus();
  }

  function arrivalCommand(row, action, patch) {
    const result = controller.decideArrival(row.id, action, patch);
    if (!result.ok) return result;
    // a fix half typed on another row stays open
    if (arrivalFixing === row.id) arrivalFixing = null;
    const chosen = row.match.candidates?.find((c) => c.id === patch?.personId)?.name ?? row.match.candidateName;
    const word = {
      approve: 'Approved',
      same: `Matched to ${chosen}`,
      different: 'Filed as someone else',
      fix: 'Fixed',
      hold: 'Held back',
      reopen: 'Decision taken back',
    }[action];
    say(`${word}: ${row.fields.traveler}’s arrival.`);
    render();
    focusArrival(row.id);
    return result;
  }

  // A button in an arrival's row; its spoken name says whose row it is.
  const rowButton = (row, text, className, onClick) => {
    const node = button(text, className, onClick);
    node.setAttribute('aria-label', `${text}: ${row.fields.traveler}`);
    return node;
  };

  function arrivalFixForm(row) {
    const field = (label, name, attrs = {}) =>
      h('label', {}, label, h('input', { name, value: row.fields[name] ?? '', ...attrs }));
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const form = h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          const patch = {};
          for (const input of form.querySelectorAll('input')) patch[input.name] = input.value;
          const result = arrivalCommand(row, 'fix', patch);
          if (!result.ok) {
            error.textContent = `Not saved: ${result.error}.`;
            error.hidden = false;
          }
        },
      },
      h(
        'div',
        { class: 'fixgrid' },
        field('Arrival date', 'date', { type: 'date', min: '1900-01-01', max: '2100-12-31' }),
        field('Arrival time', 'time', { placeholder: '3:45 PM' }),
        field('Flight', 'flight', { placeholder: 'UA 482' }),
        field('Pickup', 'pickup'),
      ),
      error,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'fix', type: 'submit', 'aria-label': `Save the fix: ${row.fields.traveler}` }, 'Save the fix'),
        rowButton(row, 'Cancel', 'quiet', () => {
          arrivalFixing = null;
          render();
          focusArrival(row.id);
        }),
      ),
    );
    return form;
  }

  function arrivalRow(row) {
    const tone = row.standing === 'waiting' ? 'wait' : row.standing === 'out' ? 'out' : row.by === 'you' ? 'you' : 'ai';
    const f = row.fields;
    const openFix = () => {
      arrivalFixing = row.id;
      render();
      focusArrival(row.id, 'input');
    };

    const who = h('td', {}, h('div', { class: `who${tone === 'out' ? ' struck' : ''}` }, f.traveler));
    who.append(
      h(
        'div',
        { class: 'note' },
        row.personId && row.personName
          ? `In the guide as ${row.personName}`
          : row.personId
            ? 'Linked to a person you held back, so the phone shows no link'
            : row.match.kind === 'close' && row.standing === 'waiting'
              ? 'Not matched to the guide yet'
              : 'Not in the guide',
        f.phone ? ` · ${f.phone}` : '',
      ),
    );
    if (f.notes) who.append(h('div', { class: 'note' }, f.notes));

    if (arrivalFixing === row.id) who.append(arrivalFixForm(row));
    else if (row.standing === 'waiting') {
      const asksPerson = row.match.kind === 'close';
      const candidates = row.match.candidates ?? [];
      who.append(
        h('div', { class: 'ask' }, arrivalReasons(row).map((reason) => h('p', {}, reason))),
        h(
          'div',
          { class: 'actions' },
          asksPerson
            ? [
                candidates.length > 1
                  ? candidates.map((c) => rowButton(row, `It is ${c.name}`, 'approve', () => arrivalCommand(row, 'same', { personId: c.id })))
                  : rowButton(row, 'Same person', 'approve', () => arrivalCommand(row, 'same')),
                rowButton(row, 'Someone else', 'quiet', () => arrivalCommand(row, 'different')),
              ]
            : rowButton(row, 'Approve as it is', 'approve', () => arrivalCommand(row, 'approve')),
          rowButton(row, 'Fix', 'fix', openFix),
          rowButton(row, 'Hold back', 'hold', () => arrivalCommand(row, 'hold')),
          row.decision && rowButton(row, 'Take the fix back', 'link', () => arrivalCommand(row, 'reopen')),
        ),
      );
    } else if (row.by === 'you' || row.decision) {
      who.append(h('div', { class: 'actions' }, rowButton(row, 'Take the decision back', 'link', () => arrivalCommand(row, 'reopen'))));
    } else {
      who.append(
        h(
          'div',
          { class: 'actions' },
          rowButton(row, 'Fix', 'link', openFix),
          rowButton(row, 'Hold back', 'link', () => arrivalCommand(row, 'hold')),
        ),
      );
    }

    return h(
      'tr',
      { class: tone === 'wait' ? 'rowwait' : tone === 'out' ? 'rowout' : '', dataset: { arrival: row.id } },
      h('td', { class: 'time' }, f.time ?? '—', h('div', { class: 'note' }, dayWord(f.date))),
      who,
      h('td', {}, flightWords(f) || h('span', { class: 'note' }, 'No flight')),
      h('td', {}, f.pickup ?? h('span', { class: 'note' }, '—')),
      h('td', {}, h('span', { class: `status ${tone}` }, h('span', { class: `light ${tone}` }), arrivalStandingWord(row))),
    );
  }

  function renderArrivals(view) {
    const loaded = view.counts.total > 0;
    $('arrivals-sub').textContent = arrivalsSummary(view.counts);
    $('arrivals-add').hidden = loaded;
    $('arrivals-body').hidden = !loaded;
    $('manifest-sample').hidden = !isSample();
    if (!loaded) return;
    $('manifest-status').textContent = '';

    // what is half typed in an open fix form survives a redraw caused by
    // something else on the page
    const openForm = $('arrivals-table').querySelector('form');
    const sameForm = openForm?.closest('tr')?.dataset.arrival === arrivalFixing;
    const typed = new Map(sameForm ? [...openForm.querySelectorAll('input')].map((input) => [input.name, input.value]) : []);
    const focused = sameForm && openForm.contains(document.activeElement) ? document.activeElement.name : null;
    $('arrivals-table').replaceChildren(
      h('thead', {}, h('tr', {}, ...['Arrives', 'Traveler', 'Flight', 'Pickup', 'Standing'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, view.rows.map(arrivalRow)),
    );
    for (const input of $('arrivals-table').querySelectorAll('form input')) {
      if (typed.has(input.name)) input.value = typed.get(input.name);
      if (focused && input.name === focused) input.focus();
    }
    const strangers = view.rows.filter(
      (row) => !row.personId && row.standing !== 'out' && !(row.match.kind === 'close' && row.standing === 'waiting'),
    ).length;
    $('manifest-note').textContent =
      `From ${view.fileName}.` + (strangers ? ` ${plural(strangers, 'traveler')} not in the guide still ${strangers === 1 ? 'goes' : 'go'} to the phone.` : '');
  }

  function addManifest(text, fileName) {
    const result = controller.addManifest({ text, fileName });
    arrivalFixing = null;
    $('manifest-file').value = '';
    if (!result.ok) {
      $('manifest-status').textContent = `That file was not added: ${result.error}.`;
      return;
    }
    say(`${plural(result.count, 'arrival')} read from ${fileName}.`);
    render();
  }

  $('manifest-file').addEventListener('change', async () => {
    const file = $('manifest-file').files[0];
    if (!file) return;
    try {
      addManifest(await file.text(), file.name);
    } catch (err) {
      $('manifest-status').textContent = `That file could not be opened: ${err.message}`;
    }
  });

  $('manifest-sample').addEventListener('click', async () => {
    try {
      const response = await fetch('./fixtures/sample-manifest.csv');
      if (!response.ok) throw new Error(`the sample is missing (${response.status})`);
      addManifest(await response.text(), 'sample-manifest.csv');
    } catch (err) {
      $('manifest-status').textContent = `The sample could not be opened: ${err.message}`;
    }
  });

  $('manifest-remove').addEventListener('click', () => {
    controller.removeManifest();
    arrivalFixing = null;
    say('Manifest removed. The guide itself is unchanged.');
    render();
  });

  // ---------- inventory (deliveries and what happens afterwards) ----------

  function focusInventory(id, selector = 'button') {
    document.querySelector(`#inventory-table tr[data-line="${CSS.escape(id)}"] ${selector}`)?.focus();
  }

  function inventoryCommand(row, action, patch) {
    const result = controller.decideInventory(row.id, action, patch);
    if (!result.ok) return result;
    // a fix half typed on another line stays open
    if (inventoryFixing === row.id) inventoryFixing = null;
    const fixed = controller.getInventory().rows.find((r) => r.id === row.id)?.decision?.decision === 'corrected';
    const word = { approve: 'Approved', fix: fixed ? 'Fixed' : 'Approved as it was', hold: 'Held back', reopen: 'Decision taken back' }[action];
    say(`${word}: ${row.fields.item}.`);
    render();
    focusInventory(row.id);
    return result;
  }

  // A button in an inventory row; its spoken name says which line it is
  // for, with the count, since one item can be on two lines.
  const lineButton = (row, text, className, onClick) => {
    const node = button(text, className, onClick);
    node.setAttribute('aria-label', `${text}: ${itemWords(row.fields)}`);
    return node;
  };

  function inventoryFixForm(row) {
    const f = row.fields;
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const choice = (name, options) =>
      h('select', { name }, options.map(([value, text]) => h('option', { value, selected: (f[name] ?? '') === value }, text)));
    const after = choice('after', [['', 'Not said'], ['return', 'Return'], ['keep', 'Keep'], ['clean', 'Clean'], ['discard', 'Throw away']]);
    const kind = choice('kind', [['', 'Not said'], ['rental', 'Rental'], ['package', 'Package'], ['owned', 'Ours']]);
    const form = h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          const patch = {};
          for (const input of form.querySelectorAll('input, select')) patch[input.name] = input.value;
          const result = inventoryCommand(row, 'fix', patch);
          if (!result.ok) {
            error.textContent = `Not saved: ${result.error}.`;
            error.hidden = false;
          }
        },
      },
      h(
        'div',
        { class: 'fixgrid' },
        h('label', {}, 'Item', h('input', { name: 'item', value: f.item ?? '' })),
        h('label', {}, 'How many', h('input', { name: 'quantity', value: f.quantity ?? '', inputmode: 'numeric', placeholder: '12' })),
        h('label', {}, 'What it is', kind),
        h('label', {}, 'After the event', after),
        h('label', {}, 'Delivery date', h('input', { name: 'date', value: f.date ?? '', type: 'date', min: '1900-01-01', max: '2100-12-31' })),
        h('label', {}, 'Delivery time', h('input', { name: 'time', value: f.time ?? '', placeholder: '10:00 AM' })),
      ),
      error,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'fix', type: 'submit', 'aria-label': `Save the fix: ${itemWords(f)}` }, 'Save the fix'),
        lineButton(row, 'Cancel', 'quiet', () => {
          inventoryFixing = null;
          render();
          focusInventory(row.id);
        }),
      ),
    );
    return form;
  }

  function inventoryRow(row) {
    const tone = row.standing === 'waiting' ? 'wait' : row.standing === 'out' ? 'out' : row.by === 'you' ? 'you' : 'ai';
    const f = row.fields;
    const openFix = () => {
      inventoryFixing = row.id;
      render();
      focusInventory(row.id, row.fields.quantity ? 'input' : 'input[name="quantity"]');
    };

    const what = h('td', {}, h('div', { class: `who${tone === 'out' ? ' struck' : ''}` }, itemWords(f)));
    if (!f.quantity) {
      what.append(h('div', { class: 'note' }, row.unread?.quantity ? `Count as written: “${row.unread.quantity}”` : 'No count'));
    }
    if (f.notes) what.append(h('div', { class: 'note' }, f.notes));

    if (inventoryFixing === row.id) what.append(inventoryFixForm(row));
    else if (row.standing === 'waiting') {
      what.append(
        h('div', { class: 'ask' }, inventoryReasons(row).map((reason) => h('p', {}, reason))),
        h(
          'div',
          { class: 'actions' },
          lineButton(row, 'Approve as it is', 'approve', () => inventoryCommand(row, 'approve')),
          lineButton(row, 'Fix', 'fix', openFix),
          lineButton(row, 'Hold back', 'hold', () => inventoryCommand(row, 'hold')),
        ),
      );
    } else if (row.by === 'you' || row.decision) {
      what.append(h('div', { class: 'actions' }, lineButton(row, 'Take the decision back', 'link', () => inventoryCommand(row, 'reopen'))));
    } else {
      what.append(
        h(
          'div',
          { class: 'actions' },
          lineButton(row, 'Fix', 'link', openFix),
          lineButton(row, 'Hold back', 'link', () => inventoryCommand(row, 'hold')),
        ),
      );
    }

    const from = h('td', {}, f.source ?? h('span', { class: 'note' }, 'No vendor'));
    const about = [kindWord(f.kind), f.tracking && `No. ${f.tracking}`].filter(Boolean).join(' · ');
    if (about) from.append(h('div', { class: 'note' }, about));
    const person = [f.contact, f.phone].filter(Boolean).join(' · ');
    if (person) from.append(h('div', { class: 'note' }, person));

    const when = h('td', { class: 'time' }, f.time ?? '—', h('div', { class: 'note' }, f.date ? dayWord(f.date) : 'No date'));
    if (row.unread?.time) when.append(h('div', { class: 'note' }, `“${row.unread.time}”`));
    if (f.deliverTo) when.append(h('div', { class: 'note' }, f.deliverTo));

    return h(
      'tr',
      { class: tone === 'wait' ? 'rowwait' : tone === 'out' ? 'rowout' : '', dataset: { line: row.id } },
      when,
      what,
      from,
      h('td', {}, afterWord(f.after) ?? h('span', { class: 'note' }, row.unread?.after ? `“${row.unread.after}”` : 'Not said')),
      h('td', {}, h('span', { class: `status ${tone}` }, h('span', { class: `light ${tone}` }), inventoryStandingWord(row))),
    );
  }

  function renderInventory(view) {
    const loaded = view.counts.total > 0;
    $('inventory-sub').textContent = inventorySummary(view.counts);
    $('inventory-add').hidden = loaded;
    $('inventory-body').hidden = !loaded;
    $('inventory-sample').hidden = !isSample();
    if (!loaded) return;
    $('inventory-status').textContent = '';

    // what is half typed in an open fix form survives a redraw caused by
    // something else on the page
    const openForm = $('inventory-table').querySelector('form');
    const sameForm = openForm?.closest('tr')?.dataset.line === inventoryFixing;
    const typed = new Map(sameForm ? [...openForm.querySelectorAll('input, select')].map((input) => [input.name, input.value]) : []);
    const focused = sameForm && openForm.contains(document.activeElement) ? document.activeElement.name : null;
    $('inventory-table').replaceChildren(
      h('thead', {}, h('tr', {}, ...['Delivered', 'Item', 'From', 'After the event', 'Standing'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, view.rows.map(inventoryRow)),
    );
    for (const input of $('inventory-table').querySelectorAll('form input, form select')) {
      if (typed.has(input.name)) input.value = typed.get(input.name);
      if (focused && input.name === focused) input.focus();
    }
    const noPlan = view.rows.filter((row) => row.standing !== 'out' && !row.fields.after).length;
    $('inventory-note').textContent =
      `From ${view.fileName}.` + (noPlan ? ` ${plural(noPlan, 'item')} with no plan for after the event can be given one on the phone.` : '');
  }

  function addInventory(text, fileName) {
    const result = controller.addInventory({ text, fileName });
    inventoryFixing = null;
    $('inventory-file').value = '';
    if (!result.ok) {
      $('inventory-status').textContent = `That file was not added: ${result.error}.`;
      return;
    }
    say(`${plural(result.count, 'inventory item')} read from ${fileName}.`);
    render();
  }

  $('inventory-file').addEventListener('change', async () => {
    const file = $('inventory-file').files[0];
    if (!file) return;
    try {
      addInventory(await file.text(), file.name);
    } catch (err) {
      $('inventory-status').textContent = `That file could not be opened: ${err.message}`;
    }
  });

  $('inventory-sample').addEventListener('click', async () => {
    try {
      const response = await fetch('./fixtures/sample-inventory.csv');
      if (!response.ok) throw new Error(`the sample is missing (${response.status})`);
      addInventory(await response.text(), 'sample-inventory.csv');
    } catch (err) {
      $('inventory-status').textContent = `The sample could not be opened: ${err.message}`;
    }
  });

  $('inventory-remove').addEventListener('click', () => {
    controller.removeInventory();
    inventoryFixing = null;
    say('Inventory list removed. The guide itself is unchanged.');
    render();
  });

  // ---------- 3 · check the AI's work ----------

  function chip(record, snap) {
    const st = snap.graph.standing[record.id];
    return h(
      'button',
      { type: 'button', class: `chip${record.kind ? ' link-chip' : ''}`, onclick: () => openInspector(record.id) },
      h('span', { class: `light ${lightClass(st)}` }),
      h('span', {}, snap.nameOf(record), ' ', h('small', {}, `${record.kind ? '' : `${typeWord(record.type)} · `}${standingWord(st, record)}`)),
    );
  }

  function renderBook(snap) {
    const book = $('book');
    book.replaceChildren(
      h('div', { class: 'book-row book-head', 'aria-hidden': 'true' }, h('span', {}, 'The guide'), h('span', {}, 'What the AI drafted from it')),
    );
    for (const entry of controller.getCoverage()) {
      const list = h('div', { class: 'book-list' });
      if (entry.note === 'heading') {
        list.append(h('span', { class: 'book-note' }, 'A heading. Nothing to draft.'));
      } else if (entry.note === 'nothing-drafted') {
        list.append(h('span', { class: 'book-note warn' }, 'Nothing was drafted from this entry. Check whether it matters.'));
      }
      for (const id of entry.recordIds) list.append(chip(snap.byId.get(id), snap));
      for (const rel of snap.state.relationships.filter((r) => r.provenance?.chunkId === entry.chunkId)) {
        list.append(chip(rel, snap));
      }
      book.append(h('div', { class: 'book-row' }, h('p', { class: 'passage' }, entry.text), list));
    }
  }

  // ---------- 4 · the rules ----------

  function renderRules(snap) {
    const config = snap.state.config;
    $('autonomy-none').checked = config.reviewEverything === true;
    $('autonomy-sure').checked = !config.reviewEverything;
    if (document.activeElement !== $('sure-percent')) {
      $('sure-percent').value = Math.round((config.thresholds.default?.autoAccept ?? 0.8) * 100);
    }
  }

  $('autonomy-none').addEventListener('change', () => {
    controller.setReviewEverything(true);
    deckIndex = 0;
    render();
    say('Nothing is filed without you now. Every undecided record is waiting for you.');
  });
  $('autonomy-sure').addEventListener('change', () => {
    controller.setReviewEverything(false);
    deckIndex = 0;
    render();
    say('The AI may file what it is sure of again.');
  });
  $('sure-percent').addEventListener('change', () => {
    const percentValue = Math.min(100, Math.max(50, Number($('sure-percent').value) || 80));
    const thresholds = structuredClone(controller.getState().config.thresholds);
    thresholds.default = { hold: 0.4, ...thresholds.default, autoAccept: percentValue / 100 };
    controller.setThresholds(thresholds);
    if (controller.getState().config.reviewEverything) controller.setReviewEverything(false);
    deckIndex = 0;
    render();
    onRulesChanged(); // other views of the same rules (the per-kind grid) re-read them
    say(`The AI must now be at least ${percentValue}% sure before it files a record on its own.`);
  });

  // ---------- the inspector ----------

  function openInspector(recordId) {
    $('toast').hidden = true;
    inspector = { recordId, fixing: false };
    renderInspector(snapshot());
    if (!$('inspector').open) $('inspector').showModal();
  }

  function openAdd(gap) {
    $('toast').hidden = true;
    inspector = { gap };
    renderInspector(snapshot());
    if (!$('inspector').open) $('inspector').showModal();
  }

  function closeInspector() {
    inspector = null;
    if ($('inspector').open) $('inspector').close();
  }
  $('inspector').addEventListener('close', () => {
    inspector = null;
  });
  $('inspector').addEventListener('click', (event) => {
    if (event.target === $('inspector')) closeInspector(); // click on the backdrop
  });

  function renderInspector(snap) {
    const dialog = $('inspector');
    if (!inspector) return;
    const close = h('div', { class: 'dialog-close' }, button('Close', 'quiet', closeInspector));

    if (inspector.gap) {
      dialog.replaceChildren(close, addForm(inspector.gap, snap));
      dialog.querySelector('input')?.focus();
      return;
    }

    const record = snap.byId.get(inspector.recordId);
    if (!record) return closeInspector();
    const st = snap.graph.standing[record.id];
    const finish = () => {
      closeInspector();
      render();
    };
    const card = recordCard(record, snap, {
      editing: inspector.fixing,
      onSubmit: (c) => saveFix(record, c, finish),
    });
    const actions = h('div', { class: 'actions' });
    const act = (action) => () => {
      command(action, record.id);
      finish();
    };

    if (inspector.fixing) {
      actions.append(
        button('Save the fix', 'fix', () => saveFix(record, card, finish)),
        button('Cancel', 'quiet', () => {
          inspector.fixing = false;
          renderInspector(snapshot());
        }),
      );
    } else if (record.decision) {
      actions.append(
        button(record.promptVersion === 'human' ? 'Remove what I added' : 'Take back my decision', 'quiet', act('reopen')),
        h('span', { class: 'note' }, record.promptVersion === 'human' ? '' : 'The record goes back to how the AI drafted it.'),
      );
    } else if (record.kind && (st.blockedBy.length || (st.waitingOn.length && !st.needsRuling))) {
      actions.append(h('span', { class: 'note' }, 'This link follows the records it joins. Decide those and it settles itself.'));
    } else {
      const startFix = () => {
        inspector.fixing = true;
        renderInspector(snapshot());
      };
      actions.append(
        ...[
          button(st.standing === 'in' ? 'I checked it, it is right' : 'Approve', 'approve', act('approve')),
          record.kind ? null : button('Fix it', 'fix', startFix),
          button('Hold back', 'hold', act('hold')),
        ].filter(Boolean),
      );
    }
    card.append(actions);
    dialog.replaceChildren(close, card);
    if (inspector.fixing) card.querySelector('input')?.focus();
  }

  // A person adds the session the AI did not draft for a guide entry.
  function addForm(gap, snap) {
    const card = h('div', { class: 'card you' });
    const chunk = snap.state.chunks.find((c) => c.id === gap.chunkId);
    const fields = [
      ['title', suggestTitle(gap.sourceText, gap.time?.text)],
      ['time', gap.time?.text ?? ''],
      ['location', gap.place?.text ?? ''],
    ];
    const table = h('table', { class: 'fields' });
    for (const [key, value] of fields) {
      table.append(h('tr', {}, h('th', { scope: 'row' }, fieldWord(key)), h('td', {}, h('input', { value, dataset: { field: key }, 'aria-label': fieldWord(key) }))));
    }
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const save = () => {
      const result = controller.addRecord({ type: 'Session', fields: collectPatch(card), chunkId: gap.chunkId });
      if (!result.ok) {
        error.textContent = `That can't be saved: ${result.errors ? result.errors.map((e) => e.message).join('; ') : result.error}`;
        error.hidden = false;
        return;
      }
      closeInspector();
      render();
      say(`Added by you: ${controller.getState().entities.find((e) => e.id === result.recordId).fields.title}.`, result.recordId);
    };
    card.append(
      h('div', { class: 'card-top' }, h('span', { class: 'card-kind' }, 'Session'), h('span', { class: 'status you' }, h('span', { class: 'light you' }), 'Added by you')),
      h('div', { class: 'card-title' }, 'Add the session the AI missed'),
      h('div', { class: 'why you' }, h('p', {}, 'The AI found a time and a place in this entry but drafted no session. The boxes are filled in from the guide text; change anything that is wrong.')),
      h(
        'div',
        { class: 'card-cols' },
        h('div', {}, h('h3', {}, 'The session'), table),
        h('div', {}, h('h3', {}, 'From the guide'), h('div', { class: 'passages' }, h('figure', {}, h('p', { class: 'passage' }, chunk?.text ?? gap.sourceText)))),
      ),
      error,
      h('div', { class: 'actions' }, button('Add to the run of show', 'fix', save), button('Cancel', 'quiet', closeInspector)),
    );
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target.matches('input')) {
        event.preventDefault();
        save();
      }
    });
    return card;
  }

  // ---------- everything ----------

  function render() {
    const snap = snapshot();
    const loaded = snap.state.source !== null;
    $('workspace').hidden = !loaded;
    $('intro').hidden = loaded;
    if (!loaded) return;

    $('guide-name').textContent = snap.state.source.text.split('\n')[0].slice(0, 90);
    const e = snap.graph.counts.entities;
    const stopped = snap.state.stopped;
    const read = stopped
      ? `The AI read ${stopped.read} of ${stopped.of} entries, then stopped answering${stopped.reason ? ` (${stopped.reason})` : ''}. It`
      : `The AI read ${plural(snap.state.chunks.length, 'entry', 'entries')} and`;
    const added = snap.state.entities.filter((record) => record.promptVersion === 'human').length;
    $('guide-note').textContent = `${isSample() ? 'Sample guide. ' : ''}${read} drafted ${plural(e.total - added, 'record')} and ${plural(snap.graph.counts.relationships.total, 'link')}.`;
    $('start-over').hidden = !isSample();

    const issues = $('issues-list');
    issues.replaceChildren();
    $('issues-block').hidden = !snap.state.issues.length;
    $('issues-title').textContent = `${plural(snap.state.issues.length, 'problem')} while reading the guide`;
    for (const issue of snap.state.issues) {
      issues.append(h('div', { class: 'issue' }, `The AI could not finish one step (${issue.stage}) on entry ${issue.chunkId}, so nothing was guessed: ${issue.reason}`));
    }

    renderTally(snap);
    const arrivals = controller.getArrivals();
    const inventory = controller.getInventory();
    renderDecide(snap, arrivals.counts.waiting + inventory.counts.waiting);
    renderShow(snap, arrivals.counts.waiting, inventory.counts.waiting);
    renderArrivals(arrivals);
    renderInventory(inventory);
    if (!$('check').hidden) renderBook(snap);
    renderRules(snap);
  }

  $('start-over').addEventListener('click', () => onStartOver());

  return {
    render,
    // a new guide was loaded: start at the first waiting record
    reset() {
      deckIndex = 0;
      fixing = null;
      arrivalFixing = null;
      inventoryFixing = null;
      lastDecided = null;
      $('toast').hidden = true;
      closeInspector();
      $('issues-block').open = false;
      $('all-records').hidden = true;
      $('toggle-records').setAttribute('aria-expanded', 'false');
      $('lights').replaceChildren();
      $('book').replaceChildren();
      showPanel('decide', false);
      render();
    },
  };
}
