import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createArticleHighlights, ArticleHighlightSnapshotBoundary, ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS } from '../../resources/js/composables/useArticleHighlights.ts';

function harness() {
    let now = 0;
    let next = 1;
    const timers = new Map();
    const observed = new Set();
    let callback;
    let disconnected = false;
    const tracker = createArticleHighlights({
        now: () => now,
        setTimer: (fn, delay) => { const id = next++; timers.set(id, { at: now + delay, fn }); return id; },
        clearTimer: (id) => timers.delete(id),
        observerFactory: (cb) => { callback = cb; return { observe: (el) => observed.add(el), unobserve: (el) => observed.delete(el), disconnect: () => { disconnected = true; observed.clear(); } }; },
    });
    function advance(ms) {
        const target = now + ms;
        while (true) {
            const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            now = due[1].at; timers.delete(due[0]); due[1].fn();
        }
        now = target;
    }
    function mount(id) { const el = { dataset: { articleId: String(id) } }; tracker.track(id, el); return el; }
    function enter(el) { callback([{ target: el, isIntersecting: true }]); }
    return { tracker, advance, mount, enter, observed, timers, disconnect: () => disconnected };
}

test('snapshot ranges identify fetched IDs regardless of publication date and persist for later pages', () => {
    const h = harness();
    h.tracker.addSnapshotRange(100, 110);
    assert.equal(h.tracker.eligible(100), false);
    assert.equal(h.tracker.eligible(101), true);
    assert.equal(h.tracker.eligible(110), true);
    assert.equal(h.tracker.eligible(111), false);
    // IDs, not publication ordering, determine the refresh boundary.
    const laterPageArticle = { id: 105, published_at: '2019-01-01T00:00:00Z' };
    assert.equal(h.tracker.eligible(laterPageArticle.id), true);
    h.tracker.addSnapshotRange(110, 115);
    assert.equal(h.tracker.eligible(113), true);
});

test('successful refresh acknowledgement dismisses the snapshot notice while later-page IDs remain highlight eligible', () => {
    const boundary = new ArticleHighlightSnapshotBoundary();
    boundary.initialize(100);
    const highlights = harness();

    // The refreshed first page contains only some of the newly fetched IDs;
    // the notification snapshot can still be acknowledged through 115.
    assert.equal(boundary.commitSuccessfulRefresh(115, true), true);
    highlights.tracker.addSnapshotRange(100, 115);
    assert.equal(boundary.current(), 115);
    assert.equal(highlights.tracker.eligible(102), true); // publication-sorted page two
    assert.equal(highlights.tracker.eligible(115), true); // first page
    assert.equal(highlights.tracker.eligible(116), false); // after the successful boundary
});

test('offscreen articles retain eligibility until viewport entry; visible lifecycle is 10s plus 5s fade', () => {
    const h = harness(); h.tracker.addSnapshotRange(1, 3);
    const el = h.mount(2);
    assert.equal(h.tracker.phase(2).value, null);
    h.advance(ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS - 1);
    assert.equal(h.tracker.eligible(2), true);
    h.enter(el); assert.equal(h.tracker.phase(2).value, 'visible');
    h.advance(9_999); assert.equal(h.tracker.phase(2).value, 'visible');
    h.advance(1); assert.equal(h.tracker.phase(2).value, 'fading');
    h.advance(5_000); assert.equal(h.tracker.phase(2).value, null);
    assert.equal(h.tracker.eligible(2), false);
});

test('snapshot eligibility expires after one hour and opening a card prevents restart', () => {
    const h = harness(); h.tracker.addSnapshotRange(0, 5);
    const el = h.mount(4); h.enter(el); h.tracker.clear(4); h.enter(el);
    assert.equal(h.tracker.phase(4).value, null);
    h.advance(ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS);
    assert.equal(h.tracker.eligible(3), false);
});

test('dispose disconnects observers and clears highlight and range timers', () => {
    const h = harness(); h.tracker.addSnapshotRange(0, 2);
    const el = h.mount(1); h.enter(el); h.tracker.dispose();
    assert.equal(h.disconnect(), true);
    assert.equal(h.timers.size, 0);
    assert.equal(h.tracker.phase(1).value, null);
});

test('failed acknowledgement and superseded refresh preserve the last successful boundary for retry', () => {
    const boundary = new ArticleHighlightSnapshotBoundary(); boundary.initialize(100);
    const h = harness();
    // The list request can advance its own cursor snapshot, but failed refresh acknowledgement does not commit highlight boundary.
    assert.equal(boundary.commitSuccessfulRefresh(110, false), false);
    assert.equal(boundary.current(), 100);
    assert.equal(boundary.commitSuccessfulRefresh(110, true), true);
    h.tracker.addSnapshotRange(boundary.current() === 110 ? 100 : 110, 110);
    assert.equal(h.tracker.eligible(101), true);
    assert.equal(h.tracker.eligible(110), true);
});

test('highlight styles use complete theme values and retain an outline while fading', async () => {
    const source = await readFile(new URL('../../resources/js/pages/feeds/Index.vue', import.meta.url), 'utf8');
    const en = await readFile(new URL('../../resources/js/i18n/locales/en.json', import.meta.url), 'utf8');
    const tr = await readFile(new URL('../../resources/js/i18n/locales/tr.json', import.meta.url), 'utf8');
    assert.match(source, /color-mix\(in srgb, var\(--primary\)/);
    assert.match(source, /\.article-highlight-visible\s*\{[^}]*outline: 2px solid/);
    assert.match(source, /box-shadow: 0 0 24px/);
    assert.match(source, /background-color: color-mix\(in srgb, var\(--primary\) 12%/);
    assert.match(source, /\.article-highlight-fading\s*\{[^}]*outline: 2px solid transparent/);
    assert.match(source, /\.article-highlight-badge/);
    assert.match(en, /"new_badge": "NEW"/);
    assert.match(tr, /"new_badge": "YENİ"/);
    assert.doesNotMatch(source, /hsl\(var\(--(?:primary|card)\)\)/);
});
