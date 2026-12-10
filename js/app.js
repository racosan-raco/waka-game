/*
 * 貴族は和歌がわからない — ゲーム本体
 * データ: data/waka.js, data/story.js ／ 保存: js/storage.js
 *
 * 状態は4つに分けて保存する。
 *   collection  和歌ごとの収録状態（完成 / 習得済み・評価）
 *   progress    編纂中の和歌の進行（解いた問題数・結果）
 *   history     問題ごとの正答履歴
 *   meta        編纂ポイント・見た物語・最後に編纂した和歌
 */
(() => {
  'use strict';

  const W = WAKA_DATA;
  const N = W.length;
  const byId = Object.fromEntries(W.map(w => [w.id, w]));

  const KANJI = (() => {
    const d = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    const a = [];
    for (let n = 1; n <= 39; n++) { const t = Math.floor(n / 10), o = n % 10; a.push(((t === 0 ? '' : (t === 1 ? '' : d[t]) + '十') + d[o]) || '十'); }
    return a;   // KANJI[0] = 一, KANJI[19] = 二十
  })();
  const GSHORT = { yougen: '活用表', jodoushi: '助動詞', shikibetsu: '識別', joshi: '助詞・係り結び', shuji: '修辞' };
  const MARKS = ['ア', 'イ', 'ウ', 'エ'];
  const CATS = ['助動詞', '助詞', '用言', '修辞', '語彙・呼応', '敬語', '和歌の補完'];
  const KEIGO_W = { id: 'keigo', author: '敬語' };   // 敬語の問題集用の見せかけの項目（和歌ではない）
  const RANKS = [[0, '見習い書生'], [80, '書生'], [300, '編纂助手'], [600, '撰者'], [900, '歌学の師']];
  const EVAL = { 3: ['見事', '一点の曇りもない。見事じゃ。'], 2: ['見込みあり', 'なかなかのものじゃ。'], 1: ['精進せよ', '間違いも、学びのうちじゃ。'] };
  const PT_MASTER = 15, WEAK_N = 10;
  /* 難易度：opts=選択肢の数、limit=解説が出るまでの誤答回数、pt=[一度で正解, やり直して正解]、done=完成ボーナス */
  const LEVELS = {
    easy:   { label: 'やさしい',   desc: '選択肢が2つ。迷ったら文法を確認しながら進めます。', opts: 2, limit: 1, pt: [6, 3],   done: 10, hideTopic: false },
    normal: { label: 'ふつう',     desc: '選択肢は4つ。本編3問で一首が仕上がります。',       opts: 4, limit: 2, pt: [10, 4],  done: 20, hideTopic: false },
    hard:   { label: 'むずかしい', desc: '選択肢は4つで、分野名のヒントなし。問題が2問増え、ポイントも多くなります。', opts: 4, limit: 2, pt: [15, 6], done: 30, hideTopic: true, extra: true }
  };
  const STATUS_LABEL = { locked: '未発見', composing: '編纂中', complete: '完成', mastered: '習得済み' };

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const stars = n => '★'.repeat(n) + '☆'.repeat(Math.max(0, 3 - n));
  const view = $('#view');
  const overlay = $('#overlay');

  /* ---------- state ---------- */
  const State = {
    collection: Store.read('collection', {}),
    progress: Store.read('progress', {}),
    history: Store.read('history', []),
    meta: Store.read('meta', {})
  };
  State.meta = Object.assign({ points: 0, storySeen: {}, lastWaka: null }, State.meta);
  if (!State.meta.storySeen) State.meta.storySeen = {};
  const save = k => Store.write(k, State[k]);

  let tab = 'home';
  let ctx = null;        // 編纂・復習の進行中コンテキスト
  let lastFocus = null;

  /* ---------- queries ---------- */
  const isDone = w => { const c = State.collection[w.id]; return !!c && (c.status === 'complete' || c.status === 'mastered'); };
  const completedCount = () => W.filter(isDone).length;
  const masteredCount = () => W.filter(w => wakaStatus(w) === 'mastered').length;
  const unlockedCount = () => Math.min(N, 3 + completedCount());
  const isUnlocked = w => W.indexOf(w) < unlockedCount();
  const wakaStatus = w => isDone(w) ? State.collection[w.id].status : (isUnlocked(w) ? 'composing' : 'locked');
  const lvl = () => (LEVELS[State.meta.level] ? State.meta.level : 'normal');
  /* 編纂の出題順（キー）。s=本編の問題、x=復習専用の問題。むずかしいでは x を最後の本編の前に挟む */
  function buildSeq(w, level) {
    const base = w.steps.map((_, i) => 's' + i);
    if (!LEVELS[level].extra) return base;
    const last = base.pop();
    return base.concat(w.extras.map((_, i) => 'x' + i), [last]);
  }
  const seqOf = id => { const p = State.progress[id]; return (p && p.seq) ? p.seq : byId[id].steps.map((_, i) => 's' + i); };
  const rawOf = (w, key) => key[0] === 's' ? w.steps[Number(key.slice(1))] : w.extras[Number(key.slice(1))];
  const stepsDone = w => isDone(w) ? w.steps.length : (State.progress[w.id] ? State.progress[w.id].results.length : 0);
  const totalOf = w => State.progress[w.id] ? seqOf(w.id).length : buildSeq(w, lvl()).length;
  const answeredQs = w => isDone(w) ? w.steps : seqOf(w.id).slice(0, stepsDone(w)).map(k => rawOf(w, k));
  const allParts = w => new Set(w.parts.map((_, i) => i));
  function revealedSet(w) {
    if (isDone(w)) return allParts(w);
    const s = new Set(w.open);
    const seq = seqOf(w.id);
    for (let i = 0; i < stepsDone(w); i++) { const r = rawOf(w, seq[i]); (r.reveals || []).forEach(x => s.add(x)); }
    return s;
  }
  const rankOf = p => RANKS.filter(r => p >= r[0]).pop()[1];
  const nextOpen = exceptId => W.find(w => w.id !== exceptId && isUnlocked(w) && !isDone(w)) || null;
  function currentWaka() {
    const last = State.meta.lastWaka && byId[State.meta.lastWaka];
    if (last && isUnlocked(last) && !isDone(last)) return last;
    return nextOpen(null);
  }

  /* ---------- scroll (巻物) ---------- */
  function scrollHTML(w, shown, o = {}) {
    const parts = w.parts.map((p, i) => {
      const on = shown.has(i);
      const chars = Array.from(p).map(c => `<span class="ch${on ? ' shown' : ''}" data-ch="${esc(c)}" aria-hidden="true"></span>`).join('');
      return `<p class="part" data-i="${i}">${chars}</p>`;
    }).join('');
    const label = w.parts.map((p, i) => shown.has(i) ? p : '（空欄）').join(' ');
    const by = o.byline === false ? '' : `<span class="byline">${esc(w.author)}</span>`;
    return `<div class="scroll${o.mini ? ' mini' : ''}${o.done ? ' done' : ''}"><span class="rod"></span><div class="paper"><div class="waka" role="img" aria-label="${esc(label)}">${parts}${by}</div><span class="seal" aria-hidden="true">編</span></div><span class="rod"></span></div>`;
  }
  function revealParts(root, idxs) {
    let d = 0;
    idxs.forEach(i => {
      const part = root.querySelector(`.part[data-i="${i}"]`);
      if (!part) return;
      $$('.ch', part).forEach(ch => {
        if (ch.classList.contains('shown')) return;
        ch.style.setProperty('--d', d + 'ms');
        ch.classList.add('shown', 'inking');
        d += 60;
      });
    });
    const waka = root.querySelector('.waka');
    if (waka) {
      const w = ctx && ctx.w;
      if (w) waka.setAttribute('aria-label', w.parts.map((p, i) => ctx.shown.has(i) ? p : '（空欄）').join(' '));
    }
  }

  /* ---------- navigation ---------- */
  function setTab(t) {
    tab = t;
    const navTab = (t === 'compose') ? 'home' : t;
    $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === navTab ? 'page' : 'false'));
    if (t === 'home') renderHome();
    else if (t === 'collection') renderCollection();
    else if (t === 'glossary') renderGlossary();
    else if (t === 'records') renderRecords();
    window.scrollTo(0, 0);
  }
  $$('.tab').forEach(b => b.addEventListener('click', () => { ctx = null; setTab(b.dataset.tab); }));

  /* ---------- home (文机) ---------- */
  function levelHTML(cur) {
    const L = LEVELS[lvl()];
    const p = cur && State.progress[cur.id];
    const keep = (p && p.results.length > 0 && (p.level || 'normal') !== lvl()) ? `いま編纂中の歌は「${LEVELS[p.level || 'normal'].label}」のまま進みます。` : '';
    const btns = Object.keys(LEVELS).map(k => `<button type="button" class="lvl-btn" role="radio" aria-checked="${k === lvl()}" data-level="${k}">${LEVELS[k].label}</button>`).join('');
    return `<div class="lvl-wrap"><span class="lvl-label" id="lvlLabel">難易度</span><div class="lvl" role="radiogroup" aria-labelledby="lvlLabel">${btns}</div><p class="sec-sub lvl-desc">${esc(L.desc)} 変更は、次に編纂を始める歌から反映されます。${esc(keep)}</p></div>`;
  }
  function renderHome() {
    const done = completedCount();
    const pts = State.meta.points;
    const cur = currentWaka();
    const finished = done >= N;
    const dots = W.map(w => { const s = wakaStatus(w); return `<i class="dot ${s === 'locked' ? '' : 'on-' + s}"></i>`; }).join('');
    const started = cur && stepsDone(cur) > 0;
    const canWeak = done >= 1 && State.history.length >= 3;

    const hero = `
    <section class="hero" aria-label="タイトル">
      <h1 class="title-v" aria-label="貴族は和歌がわからない">貴族は<br>和歌が<br><span>わからない</span></h1>
      <div class="hero-info">
        <p class="lede">${finished ? '白紙だった巻物は、一冊の和歌集になりました。朝廷への奏上も無事に済みました。' : '貴族から頼まれたのは、朝廷に奉る和歌集づくり。文法の仕組みを解き明かして、巻物の空欄を一首ずつ埋めていこう。'}</p>
        <div class="progress">
          <p class="count">収録<b>${done}</b>/ ${N} 首</p>
          <div class="dots" role="img" aria-label="収録 ${done} 首、習得済み ${masteredCount()} 首">${dots}</div>
        </div>
        <dl class="stats">
          <div><dt>編纂ポイント</dt><dd>${pts}</dd></div>
          <div><dt>貴族からの評価</dt><dd>${rankOf(pts)}</dd></div>
          <div><dt>習得済み</dt><dd>${masteredCount()} / ${N}</dd></div>
        </dl>
        ${levelHTML(cur)}
        <div class="cta-row">
          ${finished
            ? '<button type="button" class="btn primary" data-go="collection">和歌集を読み返す</button>'
            : `<button type="button" class="btn primary" data-start="${cur.id}">${started ? '続きから編纂する' : '編纂を始める'}</button>`}
          <button type="button" class="btn" data-go="glossary">文法入門</button>
          <button type="button" class="btn" data-weak="敬語">敬語の練習</button>
          ${canWeak ? '<button type="button" class="btn" data-weak="all">苦手を復習</button>' : ''}
        </div>
      </div>
    </section>`;

    let now = '';
    if (cur && !finished) {
      const n = stepsDone(cur);
      now = `
      <section class="sec" aria-label="いま取り組む和歌">
        <h2>いま、編纂している歌</h2>
        <p class="sec-sub">第${KANJI[W.indexOf(cur)]}首 ・ ${esc(cur.author)}</p>
        <div class="now" style="margin-top:14px">
          <div>${scrollHTML(cur, revealedSet(cur), {})}</div>
          <div class="now-info">
            <h3>${n === 0 ? 'まだ一字も入っていない巻物' : `${n} / ${totalOf(cur)} の問いを解いた`}</h3>
            <div class="meter" role="img" aria-label="進み具合 ${n} / ${totalOf(cur)}">${Array.from({ length: totalOf(cur) }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</div>
            <p class="sec-sub">問いに答えるたび、空欄に墨が入ります。何度間違えても、最後には一首が仕上がります。</p>
            <div><button type="button" class="btn" data-start="${cur.id}">この歌を編纂する</button></div>
          </div>
        </div>
      </section>`;
    }

    const reqs = W.map((w, i) => {
      const st = wakaStatus(w);
      const no = `第${KANJI[i]}首`;
      if (st === 'locked') {
        const remain = Math.max(1, i - 2 - done);
        return `<button type="button" class="req" disabled><span class="req-no">${no}</span><span class="locked-box" aria-hidden="true">？</span><span class="req-meta"><span class="chip st-locked">未発見</span><span class="sec-sub">あと${remain}首で依頼が届く</span></span></button>`;
      }
      const n = stepsDone(w);
      const label = st === 'composing' ? `編纂中 ${n}/${totalOf(w)}` : STATUS_LABEL[st];
      return `<button type="button" class="req" data-open="${w.id}"><span class="req-no">${no}</span>${scrollHTML(w, revealedSet(w), { mini: true, byline: false })}<span class="req-meta"><span class="chip st-${st}">${label}</span><span class="req-author">${esc(w.author)}</span></span></button>`;
    }).join('');

    view.innerHTML = hero + now + `<section class="sec"><h2>依頼の一覧</h2><p class="sec-sub">解放された歌から、好きな順に編纂できます。</p><div class="reqs">${reqs}</div></section>`;
  }

  view.addEventListener('click', e => {
    if (handleTut(e)) return;
    const lv = e.target.closest('[data-level]');
    if (lv) { State.meta.level = lv.dataset.level; save('meta'); renderHome(); const nb = $(`[data-level="${lv.dataset.level}"]`); if (nb) nb.focus(); return; }
    const gm = e.target.closest('[data-gmode]');
    if (gm) { gMode = gm.dataset.gmode; renderGlossary(); return; }
    const tt = e.target.closest('[data-tut]');
    if (tt) { openTutorial(tt.dataset.tut); return; }
    const wk = e.target.closest('[data-weak]');
    if (wk) { startWeak(wk.dataset.weak === 'all' ? null : wk.dataset.weak); return; }
    const gj = e.target.closest('[data-gjump]');
    if (gj) { gjump(view, gj.dataset.gjump); return; }
    const gl = e.target.closest('[data-gloss]');
    if (gl) { openGlossary(gl.dataset.gloss); return; }
    const go = e.target.closest('[data-go]');
    if (go) { setTab(go.dataset.go); return; }
    const st = e.target.closest('[data-start]');
    if (st) { startCompose(st.dataset.start); return; }
    const op = e.target.closest('[data-open]');
    if (op) {
      const w = byId[op.dataset.open];
      if (tab === 'home' && !isDone(w)) startCompose(w.id); else openDetail(w.id);
      return;
    }
    const rp = e.target.closest('[data-replay]');
    if (rp) { playStory(rp.dataset.replay, null); return; }
    if (e.target.closest('#resetBtn')) { confirmReset(); }
  });

  /* ---------- compose / review / weak ---------- */
  function startCompose(id) {
    const w = byId[id];
    if (!w || !isUnlocked(w)) return;
    if (isDone(w)) { openDetail(id); return; }
    State.meta.lastWaka = id; save('meta');
    if (!State.progress[id]) State.progress[id] = { results: [] };
    const p = State.progress[id];
    if (p.results.length === 0) { p.level = lvl(); p.seq = buildSeq(w, p.level); }
    else { p.level = p.level || 'normal'; p.seq = p.seq || w.steps.map((_, i) => 's' + i); }
    save('progress');
    ctx = { mode: 'compose', w, cw: w, level: p.level, seq: p.seq, i: p.results.length, shown: revealedSet(w), log: [] };
    enterCompose();
  }
  function startReview(id) {
    const w = byId[id];
    if (!w || !isDone(w)) return;
    const list = w.steps.map((raw, i) => ({ w, raw, key: 's' + i })).filter(it => it.raw.type === 'grammar')
      .concat(w.extras.map((raw, i) => ({ w, raw, key: 'x' + i })));
    ctx = { mode: 'review', w, cw: w, level: lvl(), list, i: 0, ok: 0, log: [] };
    enterCompose();
  }
  function startWeak(cat) {
    const list = weakPool(cat).slice(0, WEAK_N);
    if (!list.length) return;
    ctx = { mode: 'weak', w: null, cw: null, level: lvl(), list, i: 0, ok: 0, log: [], cat: cat || null, shownFor: null };
    enterCompose();
  }
  function enterCompose() { tab = 'compose'; setNavHome(); renderCompose(); }
  function setNavHome() { $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === 'home' ? 'page' : 'false')); }

  /* 苦手の復習：収録済みの歌から、間違えた問題と正答率の低い分野を優先して集める */
  function catStats() {
    const s = {};
    State.history.forEach(h => { const c = s[h.cat] || (s[h.cat] = [0, 0]); c[1]++; if (h.ok) c[0]++; });
    return s;
  }
  function weakPool(cat) {
    const miss = {};
    State.history.forEach(h => { if (!h.ok) { const k = h.w + '|' + h.topic; miss[k] = (miss[k] || 0) + 1; } });
    const st = catStats();
    const items = [];
    W.filter(isDone).forEach(w => {
      w.steps.forEach((raw, i) => { if (raw.type === 'grammar') items.push({ w, raw, key: 's' + i }); });
      w.extras.forEach((raw, i) => items.push({ w, raw, key: 'x' + i }));
    });
    if (cat === '敬語' || (!cat && State.history.some(h => h.cat === '敬語'))) KEIGO_QUESTIONS.forEach(raw => items.push({ w: KEIGO_W, raw, key: raw.id }));
    return items.filter(it => !cat || it.raw.cat === cat).map(it => {
      const c = st[it.raw.cat];
      const acc = c ? c[0] / c[1] : 1;
      return { it, score: (miss[it.w.id + '|' + it.raw.topic] || 0) * 10 + (1 - acc) * 20 + Math.random() * 5 };
    }).sort((a, b) => b.score - a.score).map(x => x.it);
  }

  const listLen = () => ctx.mode === 'compose' ? ctx.seq.length : ctx.list.length;
  function currentItem() {
    if (ctx.mode === 'compose') { const key = ctx.seq[ctx.i]; return { w: ctx.w, raw: rawOf(ctx.w, key), key }; }
    return ctx.list[ctx.i];
  }

  function renderCompose() {
    view.innerHTML = `
    <div class="compose">
      <div class="compose-top">
        <button type="button" class="btn ghost small" id="back">← 文機へ</button>
        <div class="who-now" id="whoNow"></div>
      </div>
      <div class="compose-grid">
        <div class="compose-scroll" id="scrollWrap"></div>
        <div id="qwrap" aria-live="polite"></div>
      </div>
    </div>`;
    $('#back').addEventListener('click', () => { const m = ctx && ctx.mode; ctx = null; setTab(m === 'weak' ? 'records' : 'home'); });
    if (ctx.mode === 'compose') $('#scrollWrap').innerHTML = scrollHTML(ctx.w, ctx.shown, {});
    else if (ctx.mode === 'review') $('#scrollWrap').innerHTML = scrollHTML(ctx.w, allParts(ctx.w), { done: true });
    window.scrollTo(0, 0);
    showQuestion();
  }

  function updateWho() {
    const L = LEVELS[ctx.level];
    const lv = `<span class="chip lvl-chip">${L.label}</span>`;
    const n = listLen();
    if (ctx.mode === 'weak') {
      const w = ctx.cw;
      const who = w === KEIGO_W ? '敬語の問題' : `第${KANJI[W.indexOf(w)]}首 ${esc(w.author)}`;
      const label = ctx.cat === '敬語' ? '敬語の練習' : `苦手の復習${ctx.cat ? '（' + esc(ctx.cat) + '）' : ''}`;
      $('#whoNow').innerHTML = `<span>${label}</span><b>${who}</b><span>全${n}問</span>${lv}`;
    } else {
      const w = ctx.w;
      $('#whoNow').innerHTML = `<span>${ctx.mode === 'compose' ? '編纂中' : '復習'}</span><b>第${KANJI[W.indexOf(w)]}首 ${esc(w.author)}</b><span>全${n}問</span>${lv}`;
    }
  }

  function prepare(raw, w) {
    if (raw.type !== 'complete') return raw;
    const idx = raw.reveals[0];
    const correct = w.parts[idx];
    const pool = shuffle(Array.from(new Set(W.filter(x => x !== w).map(x => x.parts[idx]).filter(p => p !== correct))));
    return {
      type: 'complete', cat: '和歌の補完', topic: '和歌の補完',
      q: '現代語訳を手がかりに、巻物の空欄に入る句を選びましょう。',
      focusLabel: '現代語訳', focus: w.translation,
      options: [correct].concat(pool.slice(0, 3)), answer: 0,
      explain: `正解は「${correct}」（${w.reading[idx]}）。現代語訳と、ここまでに現れた句のつながりから選びます。`,
      reveals: raw.reveals
    };
  }

  function keigoPanelHTML() {
    return `<div class="tcard keigo-panel"><h4>敬語の3種類</h4><table class="gtable"><thead><tr><th>種類</th><th>敬意の向く先</th></tr></thead><tbody><tr><th scope="row">尊敬語</th><td>動作をする人</td></tr><tr><th scope="row">謙譲語</th><td>動作を受ける人</td></tr><tr><th scope="row">丁寧語</th><td>読み手・聞き手</td></tr></tbody></table><p class="ttip">迷ったら、「だれの動作か」を考えましょう。</p></div>`;
  }
  const tutFor = q => {
    if (q.cat === '用言' && /形容/.test(q.topic + q.q)) return 'keiyoushi';
    return TUTORIAL_BY_CAT[q.cat] || TUTORIAL[0].id;
  };

  function showQuestion() {
    if (ctx.i >= listLen()) {
      if (ctx.mode === 'compose') finishWaka(); else if (ctx.mode === 'review') finishReview(); else finishWeak();
      return;
    }
    const it = currentItem();
    ctx.cw = it.w; ctx.key = it.key;
    if (ctx.mode === 'weak' && ctx.shownFor !== it.w.id) {
      $('#scrollWrap').innerHTML = it.w === KEIGO_W ? keigoPanelHTML() : scrollHTML(it.w, allParts(it.w), { done: true });
      ctx.shownFor = it.w.id;
    }
    updateWho();
    const q = prepare(it.raw, it.w);
    const L = LEVELS[ctx.level];
    ctx.q = q; ctx.attempts = 0; ctx.resolved = false;
    const idxs = L.opts === 2 ? [0, 1] : q.options.map((_, k) => k);   // やさしい：正解＋紛らわしい誤答1つ
    ctx.order = shuffle(idxs);
    const opts = ctx.order.map((k, d) => `<li><button type="button" class="opt" data-d="${d}"><span class="mark" aria-hidden="true">${MARKS[d]}</span><span class="txt">${esc(q.options[k])}</span></button></li>`).join('');
    const focus = q.focusLabel
      ? `<div class="q-focus"><small>${q.focusLabel}</small>${esc(q.focus)}</div>`
      : `<div class="q-focus"><small>着目</small>「${esc(q.focus)}」</div>`;
    const chips = (L.hideTopic ? '' : `<span class="chip">${esc(q.topic)}</span>`) + `<span class="chip lvl-chip">${L.label}</span>`;
    $('#qwrap').innerHTML = `
    <section class="qcard" aria-label="問題">
      <div class="q-meta"><span class="q-chips">${chips}</span><span class="qn">第${ctx.i + 1}問 / ${listLen()}</span></div>
      <p class="q-prompt">${esc(q.q)}</p>
      ${focus}
      <ul class="opts">${opts}</ul>
      <div class="fb" id="fb"></div>
      <div class="q-actions"><span class="q-tools"><button type="button" class="btn small ${ctx.level === 'easy' ? 'soft' : 'ghost'}" data-tut="${tutFor(q)}">文法を確認する</button>${q.cat === '敬語' ? '' : `<button type="button" class="btn ghost small" data-gloss="${GLOSSARY_BY_CAT[q.cat] || 'yougen'}">活用表・用語</button>`}</span><button type="button" class="btn primary" id="next" hidden></button></div>
    </section>`;
  }

  view.addEventListener('click', e => {
    const b = e.target.closest('.opt');
    if (b && ctx) { onChoose(Number(b.dataset.d)); return; }
    if (e.target.closest('#next') && ctx) { ctx.i++; showQuestion(); }
  });

  function record(ok) {
    const q = ctx.q;
    State.history.push({ t: Date.now(), w: ctx.cw.id, q: ctx.key, topic: q.topic, cat: q.cat, ok: ok ? 1 : 0, mode: ctx.mode, lv: ctx.level });
    if (State.history.length > 1500) State.history = State.history.slice(-1500);
    save('history');
  }

  function onChoose(d) {
    if (ctx.resolved) return;
    const q = ctx.q;
    const L = LEVELS[ctx.level];
    const btns = $$('.opt');
    const fb = $('#fb');
    if (ctx.order[d] === q.answer) {
      ctx.resolved = true;
      const first = ctx.attempts === 0;
      btns.forEach((b, i) => { b.disabled = true; b.classList.remove('hint'); if (i === d) b.classList.add('ok'); else if (!b.classList.contains('ng')) b.classList.add('dim'); });
      let gain = '';
      if (ctx.mode === 'compose') {
        const pts = first ? L.pt[0] : L.pt[1];
        State.progress[ctx.w.id].results.push({ ok: first ? 1 : 0, pt: pts });
        State.meta.points += pts;
        save('progress'); save('meta');
        gain = `<p class="pt">編纂ポイント +${pts}</p>`;
        const rv = q.reveals || [];
        rv.forEach(x => ctx.shown.add(x));
        if (rv.length) revealParts($('#scrollWrap'), rv);
      } else {
        if (first) ctx.ok++;
        ctx.log.push({ cat: q.cat, ok: first ? 1 : 0 });
      }
      record(first);
      fb.innerHTML = `<p class="verdict ok">${first ? '正解。' : '正解です。解説を読んで、次へ進みましょう。'}</p><p>${esc(q.explain)}</p>${gain}`;
      const next = $('#next');
      const last = ctx.i >= listLen() - 1;
      next.textContent = last ? (ctx.mode === 'compose' ? '和歌を仕上げる' : '結果を見る') : '次の問いへ';
      next.hidden = false;
      next.focus({ preventScroll: false });
    } else {
      ctx.attempts++;
      btns[d].disabled = true; btns[d].classList.add('ng');
      if (ctx.attempts >= L.limit) {
        const ci = ctx.order.indexOf(q.answer);
        btns.forEach((b, i) => { if (i !== ci) { b.disabled = true; if (!b.classList.contains('ng')) b.classList.add('dim'); } });
        btns[ci].classList.add('hint');
        fb.innerHTML = `<p class="verdict ng">答えはこの選択肢です。</p><p>${esc(q.explain)}</p><p class="sec-sub">解説を読んだら、光っている選択肢を選んで進みましょう。</p>`;
      } else {
        fb.innerHTML = `<p class="verdict ng">惜しい。</p><p>${L.hideTopic ? '' : `「${esc(q.topic)}」に注目して、`}もう一度考えてみましょう。</p>${L.hideTopic ? '' : '<p class="sec-sub">迷ったら「文法を確認する」で、基本を見直せます。</p>'}`;
      }
    }
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && overlay.classList.contains('on') && overlay.dataset.kind === 'modal') { closeOverlay(); return; }
    if (!ctx || tab !== 'compose' || overlay.classList.contains('on') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[1-4]$/.test(e.key) && ctx.q && !ctx.resolved) {
      const b = $$('.opt')[Number(e.key) - 1];
      if (b && !b.disabled) onChoose(Number(e.key) - 1);
    }
  });

  /* ---------- finishing ---------- */
  function finishWaka() {
    const w = ctx.w;
    const p = State.progress[w.id];
    const res = p.results;
    const level = p.level || 'normal';
    const L = LEVELS[level];
    const firstOk = res.filter(r => r.ok).length;
    const ratio = res.length ? firstOk / res.length : 0;
    const star = ratio >= 0.999 ? 3 : (ratio >= 0.6 ? 2 : 1);
    const before = completedCount();
    const unlockedBefore = Math.min(N, 3 + before);
    State.collection[w.id] = { status: 'complete', stars: star, at: Date.now(), level };
    State.meta.points += L.done;
    save('collection'); save('meta');
    ctx.shown = allParts(w);

    const after = before + 1;
    const unlockedAfter = Math.min(N, 3 + after);
    const earned = res.reduce((a, r) => a + (typeof r.pt === 'number' ? r.pt : (r.ok ? 10 : 4)), 0) + L.done;
    const [evalLabel] = EVAL[star];
    const newWaka = unlockedAfter > unlockedBefore ? W[unlockedBefore] : null;
    const story = nextUnseenStory();
    const finished = after >= N;
    const nxt = nextOpen(w.id);

    $('#scrollWrap').innerHTML = scrollHTML(w, ctx.shown, { done: true });
    $('#whoNow').innerHTML = `<span>編纂完了</span><b>第${KANJI[W.indexOf(w)]}首 ${esc(w.author)}</b><span class="chip lvl-chip">${L.label}</span>`;
    $('#qwrap').innerHTML = `
    <section class="done-card" aria-label="編纂の結果">
      <p class="kicker">一首、仕上がる</p>
      <h2>${esc(w.author)}の歌が、和歌集に収められました</h2>
      <div class="big-stars" role="img" aria-label="貴族からの評価 ${star} / 3">${stars(star)}</div>
      <blockquote class="lord"><b>中納言</b>${esc(EVAL[star][1])}${esc(w.lord)}</blockquote>
      <ul class="rewards">
        <li><span>和歌集への収録</span><b>${after} / ${N} 首目</b></li>
        <li><span>編纂ポイント（難易度：${L.label}）</span><b>+${earned}</b></li>
        <li><span>貴族からの評価</span><b>${stars(star)} ${evalLabel}</b></li>
        <li><span>新しい和歌の解放</span><b>${newWaka ? `第${KANJI[unlockedBefore]}首の依頼が届いた` : (finished ? '全ての歌を収録' : 'なし')}</b></li>
        <li><span>物語</span><b>${story ? (finished ? 'エンディングへ' : '場面が進む') : '—'}</b></li>
      </ul>
      <p class="trans"><b>現代語訳</b>　${esc(w.translation)}</p>
      <div class="modal-actions">
        ${(!finished && nxt) ? '<button type="button" class="btn primary" id="goNext">次の和歌へ</button>' : ''}
        <button type="button" class="btn ${(!finished && nxt) ? '' : 'primary'}" id="goBook">この歌を和歌集で読む</button>
        <button type="button" class="btn ghost" id="goHome">文机へ</button>
      </div>
    </section>`;
    const run = fn => () => runStories(fn);
    const nx = $('#goNext');
    if (nx) nx.addEventListener('click', run(() => startCompose(nxt.id)));
    $('#goBook').addEventListener('click', run(() => { ctx = null; setTab('collection'); openDetail(w.id); }));
    $('#goHome').addEventListener('click', run(() => { ctx = null; setTab('home'); }));
    window.scrollTo(0, 0);
  }

  function finishReview() {
    const w = ctx.w;
    const n = ctx.list.length;
    const need = Math.ceil(n * 0.75);
    const pass = ctx.ok >= need;
    const was = wakaStatus(w);
    let gained = false;
    if (pass && was === 'complete') {
      State.collection[w.id].status = 'mastered';
      State.meta.points += PT_MASTER;
      save('collection'); save('meta');
      gained = true;
    }
    $('#whoNow').innerHTML = `<span>復習の結果</span><b>第${KANJI[W.indexOf(w)]}首 ${esc(w.author)}</b>`;
    $('#qwrap').innerHTML = `
    <section class="done-card" aria-label="復習の結果">
      <p class="kicker">復習の結果</p>
      <h2>${ctx.ok} / ${n} 問、一度で正解しました</h2>
      <p>${gained ? `「習得済み」になりました。編纂ポイント +${PT_MASTER}` : (pass ? (was === 'mastered' ? 'この歌はすでに習得済みです。よく覚えています。' : '合格ラインを超えました。') : `あと一歩です。${need}問以上を一度で正解すると、習得済みになります。何度でも挑戦できます。`)}</p>
      <div class="modal-actions">
        ${pass ? '' : '<button type="button" class="btn primary" id="retry">もう一度、復習する</button>'}
        <button type="button" class="btn ${pass ? 'primary' : ''}" id="goBook">和歌集へ</button>
        <button type="button" class="btn ghost" id="goHome">文机へ</button>
      </div>
    </section>`;
    const r = $('#retry');
    if (r) r.addEventListener('click', () => startReview(w.id));
    $('#goBook').addEventListener('click', () => { ctx = null; setTab('collection'); openDetail(w.id); });
    $('#goHome').addEventListener('click', () => { ctx = null; setTab('home'); });
  }

  function finishWeak() {
    const n = ctx.list.length;
    const by = {};
    ctx.log.forEach(l => { const c = by[l.cat] || (by[l.cat] = [0, 0]); c[1]++; c[0] += l.ok; });
    const rows = Object.entries(by).map(([c, v]) => `<li><span>${esc(c)}</span><b>${v[0]} / ${v[1]}</b></li>`).join('');
    const cat = ctx.cat;
    const kei = cat === '敬語';
    $('#whoNow').innerHTML = `<span>${kei ? '敬語の練習の結果' : '苦手の復習の結果'}</span>`;
    $('#qwrap').innerHTML = `
    <section class="done-card" aria-label="復習の結果">
      <p class="kicker">${kei ? '敬語の練習の結果' : '苦手の復習の結果'}</p>
      <h2>${ctx.ok} / ${n} 問、一度で正解しました</h2>
      <ul class="rewards">${rows}</ul>
      <p class="trans">間違えた問題は、次の復習でまた出やすくなります。ポイントは付きません。</p>
      <div class="modal-actions">
        <button type="button" class="btn primary" id="retry">${kei ? 'もう一度、練習する' : 'もう一度、復習する'}</button>
        <button type="button" class="btn" id="goRec">記録へ</button>
        <button type="button" class="btn ghost" id="goHome">文机へ</button>
      </div>
    </section>`;
    $('#retry').addEventListener('click', () => startWeak(cat));
    $('#goRec').addEventListener('click', () => { ctx = null; setTab('records'); });
    $('#goHome').addEventListener('click', () => { ctx = null; setTab('home'); });
  }

  /* ---------- collection (和歌集) ---------- */
  function renderCollection() {
    const done = completedCount();
    const leaves = W.map((w, i) => {
      const st = wakaStatus(w);
      const no = `第${KANJI[i]}首`;
      if (st === 'locked') {
        return `<button type="button" class="leaf" disabled><span class="req-no">${no}</span><span class="locked-box" aria-hidden="true">？</span><span class="leaf-meta"><span class="chip st-locked">未発見</span><span class="sec-sub">作者不明</span></span></button>`;
      }
      const c = State.collection[w.id];
      const n = stepsDone(w);
      const label = st === 'composing' ? `編纂中 ${n}/${totalOf(w)}` : STATUS_LABEL[st];
      return `<button type="button" class="leaf" data-open="${w.id}"><span class="req-no">${no}</span>${scrollHTML(w, revealedSet(w), { mini: true, byline: false })}<span class="leaf-meta"><span class="chip st-${st}">${label}</span><span class="req-author">${esc(w.author)}</span></span>${c ? `<span class="stars" aria-label="評価 ${c.stars} / 3">${stars(c.stars)}</span>` : ''}</button>`;
    }).join('');
    view.innerHTML = `<section class="page"><div class="page-head"><p class="kicker">和歌集</p><h2>収録 ${done} / ${N} 首</h2><p>完成した歌はいつでも読み返せます。習得済み ${masteredCount()} 首。歌を選ぶと、原文・現代語訳・文法解説が開きます。</p></div><div class="book">${leaves}</div></section>`;
  }

  /* ---------- detail modal ---------- */
  function openOverlay(html, kind) {
    lastFocus = document.activeElement;
    overlay.className = 'overlay on';
    overlay.dataset.kind = kind;
    overlay.innerHTML = html;
  }
  function closeOverlay() {
    overlay.className = 'overlay';
    overlay.innerHTML = '';
    overlay.onclick = null;
    delete overlay.dataset.kind;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* noop */ } }
  }

  function openDetail(id) {
    const w = byId[id];
    const st = wakaStatus(w);
    if (st === 'locked') return;
    const done = isDone(w);
    const shown = revealedSet(w);
    const n = stepsDone(w);
    let items = answeredQs(w).filter(s => s.type === 'grammar');
    if (st === 'mastered') items = items.concat(w.extras.filter(x => !items.includes(x)));
    const topics = Array.from(new Set(items.map(q => q.topic)));
    const c = State.collection[w.id];
    const gl = items.map(q => `
      <details class="gitem"><summary><span class="chip">${esc(q.topic)}</span>「${esc(q.focus)}」</summary>
        <div class="gbody"><p>${esc(q.q)}</p><p class="ans">答え：${esc(q.options[q.answer])}</p><p>${esc(q.explain)}</p></div></details>`).join('');
    const status = done
      ? `${STATUS_LABEL[st]}　${stars(c.stars)}　難易度：${LEVELS[c.level || 'normal'].label}`
      : `編纂中（${n} / ${totalOf(w)} 問）`;
    openOverlay(`
    <div class="modal-wrap"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(w.author)}の和歌">
      <button type="button" class="x" data-close aria-label="閉じる">×</button>
      <div><p class="kicker">第${KANJI[W.indexOf(w)]}首</p><h2>${esc(w.author)}</h2></div>
      <div class="modal-scroll">${scrollHTML(w, shown, { done })}</div>
      <dl class="meta">
        <dt>原文のよみ</dt><dd>${done ? esc(w.reading.join('　')) : '編纂を終えると読めます'}</dd>
        <dt>作者</dt><dd>${esc(w.author)}</dd>
        <dt>出典</dt><dd>${done ? esc(w.source) : '編纂を終えると記されます'}</dd>
        <dt>現代語訳</dt><dd>${done ? esc(w.translation) : '編纂を終えると読めます'}</dd>
        <dt>完成状況</dt><dd>${status}</dd>
        <dt>学習した文法項目</dt><dd>${topics.length ? `<div class="chips">${topics.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : 'まだありません'}</dd>
      </dl>
      ${gl ? `<div><p class="kicker" style="margin-bottom:8px">文法解説</p><div style="display:grid;gap:8px">${gl}</div></div>` : ''}
      <div class="modal-actions">
        ${done ? '<button type="button" class="btn primary" data-review>この歌で復習する</button>' : '<button type="button" class="btn primary" data-continue>編纂を続ける</button>'}
        <button type="button" class="btn ghost" data-close>閉じる</button>
      </div>
    </div></div>`, 'modal');
    overlay.onclick = e => {
      if (e.target.closest('[data-close]') || e.target.classList.contains('modal-wrap')) { closeOverlay(); return; }
      if (e.target.closest('[data-review]')) { closeOverlay(); startReview(id); return; }
      if (e.target.closest('[data-continue]')) { closeOverlay(); startCompose(id); }
    };
    const x = $('.x', overlay); if (x) x.focus();
  }

  /* ---------- glossary (用語解説) ---------- */
  function glossaryBlock(b) {
    const note = b.note ? `<p class="gnote">${esc(b.note)}</p>` : '';
    if (b.type === 'table') {
      const head = b.head.map(h => `<th scope="col">${esc(h)}</th>`).join('');
      const rows = b.rows.map(r => `<tr>${r.map((c, i) => i === 0 ? `<th scope="row">${esc(c)}</th>` : `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
      return `<div class="gblock"><h4>${esc(b.title)}</h4><div class="tscroll" tabindex="0" role="region" aria-label="${esc(b.title)}"><table class="gtable"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>${note}</div>`;
    }
    const items = b.items.map(it => `<div><dt>${esc(it.t)}</dt><dd>${esc(it.d)}</dd></div>`).join('');
    return `<div class="gblock"><h4>${esc(b.title)}</h4><dl class="glist">${items}</dl>${note}</div>`;
  }
  function glossaryHTML() {
    const nav = GLOSSARY.map(s => `<button type="button" class="chip-btn" data-gjump="${s.id}">${esc(GSHORT[s.id] || s.title)}</button>`).join('');
    const secs = GLOSSARY.map(s => `<section class="gsec" id="g-${s.id}"><h3>${esc(s.title)}</h3><p class="sec-sub">${esc(s.lead || '')}</p>${s.blocks.map(glossaryBlock).join('')}</section>`).join('');
    return `<nav class="gnav" aria-label="用語解説の目次">${nav}</nav>${secs}`;
  }
  function gjump(root, id) {
    const el = root.querySelector('#g-' + id);
    if (!el || !el.scrollIntoView) return;
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  }
  let gMode = 'tut';
  let tutUnitId = TUTORIAL[0].id;
  function tutorialHTML(id) {
    const u = TUTORIAL.find(x => x.id === id) || TUTORIAL[0];
    const i = TUTORIAL.indexOf(u);
    const nav = TUTORIAL.map((x, k) => `<button type="button" class="chip-btn" data-tutunit="${x.id}"${x.id === u.id ? ' aria-current="true"' : ''}>${k + 1}. ${esc(x.title)}</button>`).join('');
    const cards = u.cards.map(c => {
      let h = `<section class="tcard"><h4>${esc(c.h)}</h4>`;
      (c.p || []).forEach(t => { h += `<p>${esc(t)}</p>`; });
      if (c.points) h += `<ul class="tpoints">${c.points.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;
      if (c.table) {
        h += `<div class="tscroll" tabindex="0" role="region" aria-label="${esc(c.h)}の表"><table class="gtable"><thead><tr>${c.table.head.map(t => `<th scope="col">${esc(t)}</th>`).join('')}</tr></thead><tbody>${c.table.rows.map(r => `<tr>${r.map((cell, k) => k === 0 ? `<th scope="row">${esc(cell)}</th>` : `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      }
      if (c.ex) h += `<p class="tex"><b>例</b>　${esc(c.ex)}</p>`;
      if (c.tip) h += `<p class="ttip">${esc(c.tip)}</p>`;
      return h + '</section>';
    }).join('');
    const prev = TUTORIAL[i - 1], next = TUTORIAL[i + 1];
    const foot = `<div class="tut-foot">${prev ? `<button type="button" class="btn small" data-tutunit="${prev.id}">← ${esc(prev.title)}</button>` : '<span></span>'}${next ? `<button type="button" class="btn small primary" data-tutunit="${next.id}">${esc(next.title)} →</button>` : '<span></span>'}</div>`;
    return `<nav class="gnav tut-nav" aria-label="単元の一覧">${nav}</nav><article class="tut-unit"><h3>${i + 1}. ${esc(u.title)}</h3><p class="tut-lead">${esc(u.lead)}</p>${cards}${foot}</article>`;
  }
  function renderTut(box, id) {
    tutUnitId = id;
    box.innerHTML = tutorialHTML(id);
  }
  function handleTut(e) {
    const t = e.target.closest('[data-tutunit]');
    if (!t) return false;
    const box = t.closest('.tut');
    if (box) {
      renderTut(box, t.dataset.tutunit);
      const nv = $('.tut-nav', box);
      if (nv && nv.scrollIntoView) nv.scrollIntoView({ block: 'start' });
      const cur = $('.chip-btn[aria-current="true"]', box);
      if (cur) cur.focus({ preventScroll: true });
    }
    return true;
  }
  function openTutorial(id) {
    openOverlay(`<div class="modal-wrap"><div class="modal wide" role="dialog" aria-modal="true" aria-label="文法のやさしい解説">
      <button type="button" class="x" data-close aria-label="閉じる">×</button>
      <div><p class="kicker">文法入門</p><h2>やさしい解説</h2></div>
      <div class="tut"></div>
      <div class="modal-actions"><button type="button" class="btn primary" data-close>問題に戻る</button></div>
    </div></div>`, 'modal');
    renderTut($('.tut', overlay), id);
    overlay.onclick = e => {
      if (handleTut(e)) return;
      if (e.target.closest('[data-close]') || e.target.classList.contains('modal-wrap')) closeOverlay();
    };
    const x = $('.x', overlay); if (x) x.focus({ preventScroll: true });
  }
  function renderGlossary() {
    const seg = `<div class="seg" role="tablist" aria-label="表示の切り替え"><button type="button" role="tab" aria-selected="${gMode === 'tut'}" data-gmode="tut">やさしい解説</button><button type="button" role="tab" aria-selected="${gMode === 'ref'}" data-gmode="ref">一覧表</button></div>`;
    const head = gMode === 'tut'
      ? '<p class="kicker">文法入門</p><h2>やさしい解説</h2><p>動詞の活用から、助動詞・助詞・敬語まで。単元ごとに、いちばん基本の部分だけをまとめています。読むだけで進められます。</p>'
      : '<p class="kicker">文法</p><h2>活用表と文法のまとめ</h2><p>動詞・形容詞の活用表、助動詞の接続、紛らわしい語の識別、係り結び、和歌の修辞。くわしく調べたいときに使います。</p>';
    view.innerHTML = `<section class="page"><div class="page-head">${head}</div>${seg}${gMode === 'tut' ? '<div class="tut" id="tutBox"></div>' : glossaryHTML()}</section>`;
    if (gMode === 'tut') renderTut($('#tutBox'), tutUnitId);
  }
  function openGlossary(secId) {
    openOverlay(`<div class="modal-wrap"><div class="modal wide" role="dialog" aria-modal="true" aria-label="用語解説">
      <button type="button" class="x" data-close aria-label="閉じる">×</button>
      <div><p class="kicker">用語解説</p><h2>活用表と文法のまとめ</h2></div>
      ${glossaryHTML()}
      <div class="modal-actions"><button type="button" class="btn primary" data-close>問題に戻る</button></div>
    </div></div>`, 'modal');
    overlay.onclick = e => {
      const j = e.target.closest('[data-gjump]');
      if (j) { gjump(overlay, j.dataset.gjump); return; }
      if (e.target.closest('[data-close]') || e.target.classList.contains('modal-wrap')) closeOverlay();
    };
    const x = $('.x', overlay); if (x) x.focus({ preventScroll: true });
    if (secId) gjump(overlay, secId);
  }

  /* ---------- records (記録) ---------- */
  function weakSectionHTML() {
    const st = catStats();
    const rows = CATS.filter(c => c !== '和歌の補完').map(c => {
      const s = st[c];
      return { c, n: weakPool(c).length, s, acc: s ? s[0] / s[1] : null };
    }).filter(r => r.n > 0);
    if (!rows.length) return '<div class="sec"><h2>苦手の復習</h2><p class="empty">和歌を一首収録すると、収録した歌の問題から、苦手な分野をまとめて復習できます。</p></div>';
    rows.sort((a, b) => (a.acc === null ? 2 : a.acc) - (b.acc === null ? 2 : b.acc));
    const li = rows.map(r => `<li><span><b>${esc(r.c)}</b>　${r.s ? `正答率 ${Math.round(r.acc * 100)}%（${r.s[0]}/${r.s[1]}）` : '未挑戦'}</span><button type="button" class="btn small" data-weak="${esc(r.c)}">${r.c === '敬語' ? '敬語を練習する' : 'この分野を復習'}</button></li>`).join('');
    return `<div class="sec"><h2>苦手の復習</h2><p class="sec-sub">収録した歌（と敬語の問題集）から${WEAK_N}問を集めます。間違えた問題と、正答率の低い分野を優先します。ポイントは付きません。</p><div class="cta-row" style="margin-top:10px"><button type="button" class="btn primary" data-weak="all">苦手をまとめて復習する</button></div><ul class="weak">${li}</ul></div>`;
  }
  function renderRecords() {
    const H = State.history;
    const total = H.length;
    const okN = H.filter(h => h.ok).length;
    const pct = total ? Math.round(okN / total * 100) : 0;
    const bars = CATS.map(cat => {
      const hs = H.filter(h => h.cat === cat);
      const ok = hs.filter(h => h.ok).length;
      const p = hs.length ? Math.round(ok / hs.length * 100) : 0;
      return `<div class="bar-row"><span>${cat}</span><div class="bar" role="img" aria-label="${cat} 正答率 ${p}%"><i style="width:${p}%"></i></div><span class="n">${hs.length ? `${ok}/${hs.length}` : '未挑戦'}</span></div>`;
    }).join('');
    const miss = {};
    H.filter(h => !h.ok).forEach(h => { const k = h.topic + '|' + h.w; miss[k] = (miss[k] || 0) + 1; });
    const weak = Object.entries(miss).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => {
      const [topic, wid] = k.split('|');
      const w = byId[wid];
      const open = (w && isUnlocked(w)) ? `<button type="button" class="btn small" data-open="${wid}">${esc(w.author)}の歌を開く</button>` : '';
      return `<li><span><b>${esc(topic)}</b>　つまずいた回数 ${n}</span>${open}</li>`;
    }).join('');
    const weakSection = weakSectionHTML();
    const seen = Object.entries(STORY).filter(([id]) => State.meta.storySeen[id]).map(([id, s]) =>
      `<li><span>${esc(s.title)}</span><button type="button" class="btn small" data-replay="${id}">読み返す</button></li>`).join('');

    view.innerHTML = `
    <section class="page">
      <div class="page-head"><p class="kicker">学習記録</p><h2>これまでの歩み</h2></div>
      <dl class="tiles">
        <div class="tile"><dt>解いた問題</dt><dd>${total} 問</dd></div>
        <div class="tile"><dt>一度で正解した割合</dt><dd>${total ? pct + '%' : '—'}</dd></div>
        <div class="tile"><dt>収録 / 習得</dt><dd>${completedCount()} / ${masteredCount()}</dd></div>
        <div class="tile"><dt>編纂ポイント</dt><dd>${State.meta.points}</dd></div>
      </dl>
      ${weakSection}
      <div class="sec"><h2>分野ごとの正答率</h2><p class="sec-sub">一度で正解した割合です。復習の結果も含みます。</p><div class="bars">${bars}</div></div>
      <div class="sec"><h2>つまずきやすい項目</h2>${weak ? `<ul class="weak">${weak}</ul>` : '<p class="empty">まだ間違いはありません。</p>'}</div>
      <div class="sec"><h2>物語</h2>${seen ? `<ul class="weak">${seen}</ul>` : '<p class="empty">場面は、和歌集の収録が進むと増えていきます。</p>'}</div>
      <div class="sec"><h2>はじめからやり直す</h2><p class="sec-sub">収録・進行・履歴がすべて消えます。</p><div style="margin-top:10px"><button type="button" class="btn small" id="resetBtn">進行をリセットする</button></div></div>
    </section>`;
  }

  function confirmReset() {
    openOverlay(`<div class="modal-wrap"><div class="modal confirm" role="alertdialog" aria-modal="true" aria-label="リセットの確認">
      <h2>進行をリセットしますか？</h2>
      <p>収録した和歌、編纂の途中経過、正答履歴、物語の既読がすべて消えます。元には戻せません。</p>
      <div class="modal-actions"><button type="button" class="btn primary" data-yes>リセットする</button><button type="button" class="btn ghost" data-close>やめる</button></div>
    </div></div>`, 'modal');
    overlay.onclick = e => {
      if (e.target.closest('[data-close]') || e.target.classList.contains('modal-wrap')) { closeOverlay(); return; }
      if (e.target.closest('[data-yes]')) {
        Store.clearAll();
        State.collection = {}; State.progress = {}; State.history = [];
        State.meta = { points: 0, storySeen: {}, lastWaka: null };
        closeOverlay(); ctx = null; setTab('home'); runStories();
      }
    };
    const y = $('[data-close]', overlay); if (y) y.focus();
  }

  /* ---------- story ---------- */
  function nextUnseenStory() {
    if (!State.meta.storySeen.prologue) return 'prologue';
    const done = completedCount();
    const keys = Object.keys(MILESTONES).map(Number).sort((a, b) => a - b);
    for (const m of keys) if (done >= m && !State.meta.storySeen[MILESTONES[m]]) return MILESTONES[m];
    return null;
  }
  function runStories(cb) {
    const id = nextUnseenStory();
    if (!id) { if (cb) cb(); return; }
    playStory(id, () => runStories(cb));
  }
  function playStory(id, cb) {
    const sc = STORY[id];
    if (!sc) { if (cb) cb(); return; }
    State.meta.storySeen[id] = true; save('meta');
    let i = 0;
    lastFocus = document.activeElement;
    overlay.className = 'overlay on';
    overlay.dataset.kind = 'story';
    const cls = who => who === '中納言' ? 'who-lord' : (who === 'あなた' ? 'who-you' : '');
    function draw() {
      const l = sc.lines[i];
      const last = i === sc.lines.length - 1;
      overlay.innerHTML = `<div class="story" role="dialog" aria-modal="true" aria-label="${esc(sc.title)}">
        <p class="story-title">${esc(sc.title)}</p>
        <div class="story-box"><span class="who ${cls(l.who)}">${esc(l.who)}</span><p class="said">${esc(l.text)}</p>
          <div class="story-actions"><span class="story-pos">${i + 1} / ${sc.lines.length}</span>
            ${last ? '' : '<button type="button" class="btn ghost small" data-s="skip">とばす</button>'}
            <button type="button" class="btn primary small" data-s="next">${last ? '閉じる' : '次へ'}</button></div></div></div>`;
      const nb = $('[data-s="next"]', overlay); if (nb) nb.focus();
    }
    function end() {
      overlay.onclick = null;
      overlay.className = 'overlay';
      overlay.innerHTML = '';
      delete overlay.dataset.kind;
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* noop */ } }
      if (cb) cb();
    }
    overlay.onclick = e => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      if (b.dataset.s === 'skip' || i >= sc.lines.length - 1) end();
      else { i++; draw(); }
    };
    draw();
  }

  /* ---------- boot ---------- */
  setTab('home');
  runStories();
})();
