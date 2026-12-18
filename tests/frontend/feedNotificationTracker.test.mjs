import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { computed, ref, triggerRef } from 'vue';
import { mergeArticlePages, mergeSnapshotPage } from '../../resources/js/composables/feedArticlePages.ts';
import { FeedNotificationTracker, loadAtSnapshot } from '../../resources/js/composables/feedNotificationTracker.ts';
import { refreshAndScroll, scrollDocumentToTop, shouldShowReturnToTop } from '../../resources/js/composables/scrollAfterRefresh.ts';
import {
    FeedUnreadCountState,
    runOptimisticMutation,
    runOptimisticRead,
    sumCategoryUnreadCounts,
} from '../../resources/js/composables/feedUnreadCounts.ts';

const filters = { feed_id: 7 };
const result = (count, latest_id) => ({ count, latest_id });

test('return-to-top visibility threshold and document scrolling respect reduced motion', () => {
    assert.equal(shouldShowReturnToTop(0), false);
    assert.equal(shouldShowReturnToTop(400), false);
    assert.equal(shouldShowReturnToTop(401), true);
    const calls = [];
    scrollDocumentToTop((options) => calls.push(options), () => false);
    scrollDocumentToTop((options) => calls.push(options), () => true);
    assert.deepEqual(calls, [{ top: 0, behavior: 'smooth' }, { top: 0, behavior: 'instant' }]);
});

test('keeps the notice in the sticky toolbar and articles on document scrolling', async () => {
    const page = await readFile(new URL('../../resources/js/pages/feeds/Index.vue', import.meta.url), 'utf8');
    const appHeader = await readFile(new URL('../../resources/js/components/AppSidebarHeader.vue', import.meta.url), 'utf8');
    const readStatus = await readFile(new URL('../../resources/js/composables/useReadStatus.ts', import.meta.url), 'utf8');
    const sidebar = await readFile(new URL('../../resources/js/components/AppSidebar.vue', import.meta.url), 'utf8');
    const toolbarIndex = page.indexOf('<!-- ── Sticky feed toolbar and notice');
    const toolbarClassIndex = page.indexOf('class="sticky top-0 z-10', toolbarIndex);
    const toolbarRowIndex = page.indexOf('data-slot="feed-toolbar-row"', toolbarIndex);
    const noticeRowIndex = page.indexOf('data-slot="feed-notification-row"', toolbarIndex);
    const transitionIndex = page.indexOf('<Transition', toolbarIndex);
    const articleContentIndex = page.indexOf('<!-- Main article content flows with the document. -->', transitionIndex);
    const modalIndex = page.indexOf('<!-- ── Feed Customization Modal');
    const toolbar = page.slice(toolbarIndex, articleContentIndex);
    const articles = page.slice(articleContentIndex, modalIndex);

    assert.ok(toolbarIndex >= 0 && toolbarIndex < toolbarClassIndex);
    assert.ok(toolbarClassIndex < toolbarRowIndex && toolbarRowIndex < noticeRowIndex && noticeRowIndex < transitionIndex);
    assert.match(toolbar, /sticky top-0 z-10/);
    assert.match(toolbar, /key="new-articles"/);
    assert.match(toolbar, /data-slot="feed-toolbar-row"[\s\S]*border-b border-border bg-background\/95 px-4 py-3[\s\S]*md:px-6/);
    assert.match(toolbar, /data-slot="feed-notification-row" class="px-4 md:px-6"/);
    assert.match(
        toolbar,
        /class="pointer-events-auto mx-auto mt-2 flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-primary\/15 bg-background\/95 px-3 py-2 text-sm text-foreground shadow-lg backdrop-blur-md"/,
    );
    assert.match(toolbar, /data-slot="feed-toolbar-row"[\s\S]*data-slot="feed-notification-row"/);
    assert.match(toolbar, /v-if="newArticleCount > 0 && !isSearchMode && loadedFilterSignature === JSON\.stringify\(updateFilters\(\)\)"/);
    assert.doesNotMatch(toolbar, /v-if="[^"]*scroll/i);
    assert.match(toolbar, /role="status" aria-live="polite" aria-atomic="true"/);
    assert.match(toolbar, /@click="refresh"/);
    assert.match(toolbar, /duration-\[250ms\]/);
    assert.match(toolbar, /motion-reduce:transition-none/);
    assert.match(toolbar, /enter-from-class="-translate-y-2 opacity-0/);
    assert.match(toolbar, /leave-to-class="-translate-y-2 opacity-0/);
    assert.doesNotMatch(page, /listScrollArea|100dvh/);
    assert.doesNotMatch(articles, /overflow-y-auto/);
    assert.match(readStatus, /_readIds\.value\.delete\(id\)[\s\S]*_unreadCounts\.rollbackRead\(feedId\)/);
    assert.match(readStatus, /await runOptimisticRead\([\s\S]*_readIds\.value\.has\(id\)[\s\S]*addRead\(id, feedId\)[\s\S]*axios\.patch/);
    assert.match(readStatus, /function adjustedFeedCount[\s\S]*_feedReadDelta\.value[\s\S]*_zeroedFeeds\.value[\s\S]*_unreadCounts\.unreadCount/);
    assert.match(readStatus, /return runOptimisticMutation\([\s\S]*_markAllSignal\.value =/);
    assert.match(readStatus, /applyAuthoritativeSnapshot\([\s\S]*response\.data\.affected_feed_ids[\s\S]*requestId/);
    assert.match(sidebar, /if \(\!\(await markAllAsRead\(\{ categoryId \}\)\)\) return/);
    assert.match(sidebar, /await markAllAsRead\(\{ feedId \}\)/);
    assert.doesNotMatch(sidebar, /zeroFeedsUnread|zeroFeedUnread/);
    assert.match(page, /if \(\!marked\) return;/);
    assert.match(appHeader, /class="flex h-16/);
    assert.doesNotMatch(appHeader, /\bsticky\b/);
    assert.match(page.slice(modalIndex), /max-h-\[90vh\].*overflow-y-auto/);
    assert.match(toolbar, /data-slot="feed-toolbar-row"[\s\S]*data-slot="feed-notification-row"/);
    assert.match(page, /data-article-id/);
});

test('manual refresh sequences fetch, display, acknowledgement and document scroll; failures and stale contexts do not scroll', async () => {
    const calls = [];
    let scrollTop = 640;
    let noticeCount = 3;
    const steps = [];
    const acknowledged = await refreshAndScroll({ capture: async () => { steps.push('capture'); return 20; }, load: async (id) => { steps.push(`load:${id}`); return [1, 2]; }, acknowledge: async (id, displayed) => { steps.push(`ack:${id}:${displayed.length}`); noticeCount = 0; return true; }, isCurrent: () => true, scrollTo: (options) => { calls.push(options); scrollTop = options.top; }, prefersReducedMotion: () => false });
    assert.ok(acknowledged);
    assert.deepEqual(steps, ['capture', 'load:20', 'ack:20:2']);
    assert.equal(noticeCount, 0);
    assert.deepEqual(calls, [{ top: 0, behavior: 'smooth' }]);

    calls.length = 0;
    noticeCount = 3;
    scrollTop = 640;
    const failedFetch = await refreshAndScroll({ capture: async () => 10, load: async () => null, acknowledge: async () => true, isCurrent: () => true, scrollTo: (options) => calls.push(options), prefersReducedMotion: () => false });
    assert.equal(failedFetch, null);
    assert.equal(noticeCount, 3);
    assert.equal(scrollTop, 640);
    assert.deepEqual(calls, []);

    assert.equal(await refreshAndScroll({ capture: async () => 10, load: async () => [1], acknowledge: async () => false, isCurrent: () => true, scrollTo: (options) => calls.push(options), prefersReducedMotion: () => false }), null);
    let current = true;
    let finish;
    let acknowledgeStarted;
    const started = new Promise((resolve) => { acknowledgeStarted = resolve; });
    const acknowledgement = new Promise((resolve) => { finish = resolve; });
    const stale = refreshAndScroll({ capture: async () => 10, load: async () => [1], acknowledge: () => { acknowledgeStarted(); return acknowledgement; }, isCurrent: () => current, scrollTo: (options) => calls.push(options), prefersReducedMotion: () => false });
    await started;
    current = false;
    finish(true);
    assert.equal(await stale, null);
    assert.deepEqual(calls, []);

    await refreshAndScroll({ capture: async () => 11, load: async () => [1], acknowledge: async () => true, isCurrent: () => true, scrollTo: (options) => calls.push(options), prefersReducedMotion: () => true });
    assert.deepEqual(calls, [{ top: 0, behavior: 'instant' }]);
});

test('background polling and ordinary pagination retain their request behavior without refresh scroll side effects', async () => {
    const requests = [];
    const tracker = new FeedNotificationTracker(async (params, method) => {
        requests.push({ params, method });
        return result(1, 12);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 10, generation);
    let loadedCursor;
    const existing = [{ id: 10, published_at: '2026-12-18T10:00:00Z' }];
    const incoming = [{ id: 11, published_at: '2026-12-18T11:00:00Z' }];
    let merged;
    const page = await loadAtSnapshot(async () => 10, async () => {
        loadedCursor = 'next';
        merged = mergeArticlePages(existing, incoming);
        return true;
    });
    await tracker.checkForUpdates(filters);

    assert.equal(page, 10);
    assert.equal(loadedCursor, 'next');
    assert.deepEqual(merged.map((article) => article.id), [11, 10]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.deepEqual(requests[0].params, { ...filters, after_id: 10, exclude_ids: [] });
    // Only refreshAndScroll owns the scroll callback; polling and pagination never receive one.
});

test('reconciles unread snapshots with optimistic reads and repeated polls', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 5 }, initial), true);

    counts.addRead(7);
    const startedBeforeReadPatch = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 5 }, startedBeforeReadPatch), true);
    assert.equal(counts.unreadCount(7, 99), 4);

    counts.confirmRead(7);
    const afterReadPatch = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4 }, afterReadPatch), true);
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.deepEqual(counts.getReadDeltas(), new Map());

    const repeatedPoll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4 }, repeatedPoll), true);
    assert.equal(counts.unreadCount(7, 99), 4);
});

test('rolls back rejected optimistic reads and permits a later retry', async () => {
    const counts = new FeedUnreadCountState();
    const feeds = [
        { id: 7, category_id: 2 },
        { id: 8, category_id: 2 },
    ];
    const readIds = new Set();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5, 8: 3 }, initial);
    const categoryCount = () => sumCategoryUnreadCounts(feeds, (feed) => counts.unreadCount(feed.id, 99)).get(2);
    const failedPromise = runOptimisticRead(
        () => readIds.has(42),
        () => {
            readIds.add(42);
            counts.addRead(7);
        },
        async () => {
            throw new Error('read request failed');
        },
        () => counts.confirmRead(7),
        () => {
            readIds.delete(42);
            counts.rollbackRead(7);
        },
    );
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.equal(categoryCount(), 7);
    const failed = await failedPromise;

    assert.equal(failed, false);
    assert.equal(readIds.has(42), false);
    assert.equal(counts.unreadCount(7, 5), 5);
    assert.equal(categoryCount(), 8);

    const retriedPromise = runOptimisticRead(
        () => readIds.has(42),
        () => {
            readIds.add(42);
            counts.addRead(7);
        },
        async () => ({ ok: true }),
        () => counts.confirmRead(7),
        () => {
            readIds.delete(42);
            counts.rollbackRead(7);
        },
    );
    assert.equal(counts.unreadCount(7, 99), 4);
    const retried = await retriedPromise;
    assert.equal(retried, true);

    const afterRetry = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4, 8: 3 }, afterRetry), true);
    assert.equal(counts.unreadCount(7, 5), 4);
    assert.equal(categoryCount(), 7);
});

test('optimistically updates feed and category badges before a read request resolves', async () => {
    const counts = new FeedUnreadCountState();
    const feeds = [
        { id: 7, category_id: 2 },
        { id: 8, category_id: 2 },
    ];
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 3, 8: 4 }, initial);
    const readIds = new Set();
    const feedReadDelta = ref(new Map());
    const childUnread = computed(() => {
        void feedReadDelta.value;
        return counts.unreadCount(7, 99);
    });
    const categoryUnread = computed(() => {
        void feedReadDelta.value;
        return sumCategoryUnreadCounts(feeds, (feed) => counts.unreadCount(feed.id, 99)).get(2);
    });
    let resolveRead;
    let mutationCalls = 0;
    const startRead = () =>
        runOptimisticRead(
            () => readIds.has(42),
            () => {
                readIds.add(42);
                counts.addRead(7);
                feedReadDelta.value = counts.getReadDeltas();
                triggerRef(feedReadDelta);
            },
            () => {
                mutationCalls++;
                return new Promise((resolve) => (resolveRead = resolve));
            },
            () => counts.confirmRead(7),
            () => {
                readIds.delete(42);
                counts.rollbackRead(7);
                feedReadDelta.value = counts.getReadDeltas();
                triggerRef(feedReadDelta);
            },
        );

    // Evaluate both Vue computeds before the mutation so this proves that the
    // read-delta dependency invalidates their cached values synchronously.
    assert.equal(childUnread.value, 3);
    assert.equal(categoryUnread.value, 7);

    const readRequest = startRead();
    assert.equal(readIds.has(42), true);
    assert.equal(mutationCalls, 1);
    assert.equal(childUnread.value, 2);
    assert.equal(categoryUnread.value, 6);

    // A poll started while the request is pending cannot overwrite the immediate delta.
    const concurrentPoll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 2, 8: 4 }, concurrentPoll), true);
    feedReadDelta.value = counts.getReadDeltas();
    triggerRef(feedReadDelta);
    assert.equal(childUnread.value, 2);
    assert.equal(categoryUnread.value, 6);

    // A second click while the first request is pending is ignored.
    assert.equal(await startRead(), false);
    assert.equal(mutationCalls, 1);
    assert.equal(childUnread.value, 2);

    resolveRead({ ok: true });
    assert.equal(await readRequest, true);
    assert.equal(childUnread.value, 2);
    assert.equal(categoryUnread.value, 6);

    // A later server snapshot reconciles the confirmed delta without changing its count.
    const reconciledPoll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 2, 8: 4 }, reconciledPoll), true);
    feedReadDelta.value = counts.getReadDeltas();
    triggerRef(feedReadDelta);
    assert.equal(childUnread.value, 2);
    assert.equal(categoryUnread.value, 6);
    assert.deepEqual(counts.getReadDeltas(), new Map());
});

test('does not send another read request for an article already marked read', async () => {
    const readIds = new Set([42]);
    let mutationCalls = 0;
    const applied = await runOptimisticRead(
        () => readIds.has(42),
        () => assert.fail('already-read articles must not be optimistically mutated'),
        async () => {
            mutationCalls++;
        },
        () => {},
        () => {},
    );

    assert.equal(applied, false);
    assert.equal(mutationCalls, 0);
});

test('does not apply mark-all state after a rejected request', async () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5 }, initial);
    let markAllSignalSent = false;

    const failed = await runOptimisticMutation(
        async () => {
            throw new Error('mark-all request failed');
        },
        () => {
            markAllSignalSent = true;
            counts.markAll([7]);
        },
        () => {},
    );

    assert.equal(failed, false);
    assert.equal(markAllSignalSent, false);
    assert.equal(counts.unreadCount(7, 99), 5);
});

test('defers a count response if a read mutation changes while it is in flight', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5 }, initial);
    counts.addRead(7);
    const requestStartedDuringRead = counts.beginSnapshotRequest();
    counts.confirmRead(7);

    assert.equal(counts.acceptSnapshot({ 7: 4 }, requestStartedDuringRead), true);
    assert.equal(counts.unreadCount(7, 5), 4);

    const laterRequest = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4 }, laterRequest), true);
    assert.equal(counts.unreadCount(7, 5), 4);
    assert.deepEqual(counts.getReadDeltas(), new Map());
});

test('ignores stale count responses and retains the last snapshot after a failed request', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 3 }, initial);
    const staleRequest = counts.beginSnapshotRequest();
    const latestRequest = counts.beginSnapshotRequest();

    assert.equal(counts.acceptSnapshot({ 7: 12 }, staleRequest), false);
    // A failed latest request never calls acceptSnapshot, leaving the prior successful state intact.
    assert.equal(counts.unreadCount(7, 99), 3);
    assert.equal(counts.acceptSnapshot({ 7: 2 }, latestRequest), true);
    assert.equal(counts.unreadCount(7, 99), 2);
});

test('keeps a mark-all result optimistic across older polls, then accepts a later count snapshot', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 8 }, initial);
    const oldPoll = counts.beginSnapshotRequest();

    counts.markAll([7]);
    assert.equal(counts.unreadCount(7, 99), 0);
    assert.equal(counts.acceptSnapshot({ 7: 8 }, oldPoll), true);
    assert.equal(counts.unreadCount(7, 99), 0);

    const pollAfterMarkAll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 2 }, pollAfterMarkAll), true);
    assert.equal(counts.unreadCount(7, 99), 2);
    assert.deepEqual(counts.getZeroedFeeds(), new Set());
});

test('applies authoritative mark-all counts and prevents an older poll from replacing them', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 8, 8: 3 }, initial);
    const pollStartedBeforeMarkAll = counts.beginSnapshotRequest();

    counts.applyAuthoritativeSnapshot({ 7: 0, 8: 4 }, [7], 1);
    assert.equal(counts.unreadCount(7, 99), 0);
    assert.equal(counts.unreadCount(8, 99), 3);
    assert.deepEqual(counts.getZeroedFeeds(), new Set());

    assert.equal(counts.acceptSnapshot({ 7: 8, 8: 3 }, pollStartedBeforeMarkAll), true);
    assert.equal(counts.unreadCount(7, 99), 0);
    assert.equal(counts.unreadCount(8, 99), 3);

    const pollAfterMarkAll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 1, 8: 4 }, pollAfterMarkAll), true);
    assert.equal(counts.unreadCount(7, 99), 1);
    assert.equal(counts.unreadCount(8, 99), 4);
});

test('reconciles repeated mark-all responses, new arrivals and category totals', () => {
    const counts = new FeedUnreadCountState();
    counts.applyAuthoritativeSnapshot({ 7: 0, 8: 0, 9: 2 }, [7, 8, 9], 1);
    counts.applyAuthoritativeSnapshot({ 7: 1, 8: 0, 9: 2 }, [7, 8, 9], 2);

    const feeds = [
        { id: 7, category_id: 2 },
        { id: 8, category_id: 2 },
        { id: 9, category_id: 3 },
    ];
    const categoryCounts = sumCategoryUnreadCounts(feeds, (feed) => counts.unreadCount(feed.id, 99));

    assert.equal(counts.unreadCount(7, 99), 1);
    assert.deepEqual(
        categoryCounts,
        new Map([
            [2, 1],
            [3, 2],
        ]),
    );
});

test('a successful child-feed read updates the child badge and summed category badge', async () => {
    const counts = new FeedUnreadCountState();
    const feeds = [
        { id: 7, category_id: 2 },
        { id: 8, category_id: 2 },
    ];
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 3, 8: 4 }, initial);
    const categoryCount = () => sumCategoryUnreadCounts(feeds, (feed) => counts.unreadCount(feed.id, 0)).get(2);

    assert.equal(counts.unreadCount(7, 0), 3);
    assert.equal(categoryCount(), 7);

    counts.addRead(7);
    const succeeded = await runOptimisticMutation(
        async () => ({ ok: true }),
        () => counts.confirmRead(7),
        () => counts.rollbackRead(7),
    );

    assert.equal(succeeded, true);
    assert.equal(counts.unreadCount(7, 0), 2);
    assert.equal(counts.unreadCount(8, 0), 4);
    assert.equal(categoryCount(), 6);
});

test('mark-all only reconciles affected feeds and keeps unrelated optimistic reads', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5, 8: 3 }, initial);

    counts.addRead(7);
    assert.equal(counts.unreadCount(7, 99), 4);
    counts.applyAuthoritativeSnapshot({ 7: 5, 8: 0 }, [8], 1);
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.equal(counts.unreadCount(8, 99), 0);

    counts.confirmRead(7);
    assert.equal(counts.unreadCount(7, 99), 4);
    const confirmedPoll = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4, 8: 0 }, confirmedPoll), true);
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.deepEqual(counts.getReadDeltas(), new Map());
});

test('scoped mark-all keeps fallback counts for feeds before the first poll', () => {
    const counts = new FeedUnreadCountState();

    assert.equal(counts.unreadCount(7, 5), 5);
    assert.equal(counts.applyAuthoritativeSnapshot({ 8: 0 }, [8], 1), true);

    assert.equal(counts.unreadCount(7, 5), 5);
    assert.equal(counts.unreadCount(8, 3), 0);
    assert.equal(counts.unreadCount(9, 12), 12);
});

test('scoped snapshots preserve other feed counts after and before complete polls', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5, 8: 3 }, initial);

    counts.applyAuthoritativeSnapshot({ 8: 0 }, [8], 1);
    assert.equal(counts.unreadCount(7, 99), 5);
    assert.equal(counts.unreadCount(8, 99), 0);
    assert.equal(counts.unreadCount(9, 12), 12);

    const pollStartedBeforeScopedUpdate = counts.beginSnapshotRequest();
    counts.applyAuthoritativeSnapshot({ 8: 0 }, [8], 2);
    assert.equal(counts.acceptSnapshot({ 7: 4, 8: 3 }, pollStartedBeforeScopedUpdate), true);
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.equal(counts.unreadCount(8, 99), 0);
    assert.equal(counts.unreadCount(9, 12), 12);
});

test('partial scoped snapshots retain unrelated optimistic counts through rollback', () => {
    const counts = new FeedUnreadCountState();
    counts.addRead(7);
    assert.equal(counts.unreadCount(7, 5), 4);

    counts.applyAuthoritativeSnapshot({ 8: 0 }, [8], 1);
    assert.equal(counts.unreadCount(7, 5), 4);
    assert.equal(counts.unreadCount(8, 3), 0);

    counts.rollbackRead(7);
    assert.equal(counts.unreadCount(7, 5), 5);
});

test('defers snapshots overlapping an unconfirmed read, including response-before-confirmation', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5 }, initial);

    counts.addRead(7);
    const requestDuringPendingRead = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4 }, requestDuringPendingRead), true);
    assert.equal(counts.unreadCount(7, 99), 4);

    counts.confirmRead(7);
    assert.equal(counts.unreadCount(7, 99), 4);
    const requestAfterConfirmation = counts.beginSnapshotRequest();
    assert.equal(counts.acceptSnapshot({ 7: 4 }, requestAfterConfirmation), true);
    assert.equal(counts.unreadCount(7, 99), 4);
    assert.deepEqual(counts.getReadDeltas(), new Map());
});

test('applies reversed independent mark-all responses but rejects stale same-feed responses', () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5, 8: 4 }, initial);

    // Request B (feed 8, revision 2) completes before request A (feed 7, revision 1).
    counts.applyAuthoritativeSnapshot({ 7: 5, 8: 0 }, [8], 2);
    counts.applyAuthoritativeSnapshot({ 7: 0, 8: 0 }, [7], 1);
    assert.equal(counts.unreadCount(7, 99), 0);
    assert.equal(counts.unreadCount(8, 99), 0);

    counts.applyAuthoritativeSnapshot({ 7: 1, 8: 0 }, [7], 3);
    counts.applyAuthoritativeSnapshot({ 7: 0, 8: 0 }, [7], 2);
    assert.equal(counts.unreadCount(7, 99), 1);
});

test('a failed mark-all leaves prior counts intact and later authoritative recovery applies', async () => {
    const counts = new FeedUnreadCountState();
    const initial = counts.beginSnapshotRequest();
    counts.acceptSnapshot({ 7: 5 }, initial);

    const failed = await runOptimisticMutation(
        async () => {
            throw new Error('mark-all failed');
        },
        () => counts.applyAuthoritativeSnapshot({ 7: 0 }, [7], 1),
        () => {},
    );
    assert.equal(failed, false);
    assert.equal(counts.unreadCount(7, 99), 5);

    const recovered = await runOptimisticMutation(
        async () => ({ unread_counts: { 7: 1 } }),
        (response) => counts.applyAuthoritativeSnapshot(response.unread_counts, [7], 2),
        () => {},
    );
    assert.equal(recovered, true);
    assert.equal(counts.unreadCount(7, 99), 1);
});

test('sums unread counts by the category membership supplied for active sidebar feeds', () => {
    const feeds = [
        { id: 7, category_id: 2 },
        { id: 8, category_id: 2 },
        { id: 9, category_id: 3 },
        { id: 10, category_id: null },
    ];
    const counts = new Map([
        [7, 4],
        [8, 0],
        [9, 3],
        [10, 5],
    ]);

    assert.deepEqual(
        sumCategoryUnreadCounts(feeds, (feed) => counts.get(feed.id) ?? 0),
        new Map([
            [2, 4],
            [3, 3],
        ]),
    );
});

function trackerWith(handler) {
    const calls = [];
    const tracker = new FeedNotificationTracker(async (params, method) => {
        calls.push({ params, method });

        return handler(params, calls.length);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);

    return { tracker, calls, generation };
}

test('keeps partial arrivals pending until every relevant article is displayed', async () => {
    const { tracker, generation } = trackerWith((params) => {
        if (params.through_id === 125 && params.exclude_ids.length === 20) return result(5, 125);
        return result(0, 125);
    });

    const firstPageIds = Array.from({ length: 20 }, (_, index) => 101 + index);
    assert.equal(await tracker.acknowledgeDisplayed(125, filters, firstPageIds, generation), true);
    assert.deepEqual(tracker.getState(), {
        count: 5,
        importedId: 125,
        acknowledgedId: 100,
        displayedIds: firstPageIds,
        initialized: true,
    });

    assert.equal(await tracker.acknowledgeDisplayed(125, filters, firstPageIds, generation), true);
    assert.equal(tracker.getState().count, 5);
    assert.equal(tracker.getState().acknowledgedId, 100);

    assert.equal(
        await tracker.acknowledgeDisplayed(
            125,
            filters,
            Array.from({ length: 25 }, (_, index) => 101 + index),
            generation,
        ),
        true,
    );
    assert.equal(tracker.getState().count, 0);
    assert.equal(tracker.getState().acknowledgedId, 125);
    assert.deepEqual(tracker.getState().displayedIds, []);
});

test('failed acknowledgement retains displayed IDs so a later poll does not reannounce them', async () => {
    let failAck = true;
    const { tracker, generation, calls } = trackerWith((params) => {
        if (params.through_id && failAck) {
            failAck = false;
            throw new Error('ack failed');
        }
        return result(3, 105);
    });

    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102], generation), false);
    assert.deepEqual(tracker.getState().displayedIds, [101, 102]);
    await tracker.checkForUpdates(filters);

    assert.deepEqual(calls[1].params.exclude_ids, [101, 102]);
    assert.equal(calls[1].params.after_id, 100);
    assert.equal(calls[1].method, 'POST');
    assert.equal(tracker.getState().count, 3);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('acknowledges refresh contents after an overlapping poll completes', async () => {
    let resolvePoll;
    const calls = [];
    const tracker = new FeedNotificationTracker((params, method) => {
        calls.push({ params, method });
        if (calls.length === 1) return new Promise((resolve) => (resolvePoll = resolve));

        return Promise.resolve(result(0, 105));
    });
    const firstGeneration = tracker.beginContext();
    tracker.initializeContext(filters, 100, firstGeneration);

    const oldPoll = tracker.checkForUpdates(filters);
    const refreshGeneration = tracker.beginContext();
    const refreshAcknowledgement = tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], refreshGeneration);
    await new Promise((resolve) => setImmediate(resolve));

    resolvePoll(result(5, 105));
    await Promise.all([oldPoll, refreshAcknowledgement]);

    assert.equal(calls.length, 2);
    assert.equal(calls[1].params.through_id, 105);
    assert.deepEqual(tracker.getState(), {
        count: 0,
        importedId: 105,
        acknowledgedId: 105,
        displayedIds: [],
        initialized: true,
    });
});

test('recounts rows newer than the refresh snapshot after an overlapping poll raises high-water', async () => {
    const calls = [];
    let resolveStalePoll;
    const tracker = new FeedNotificationTracker((params) => {
        calls.push(params);
        if (calls.length === 1) return result(10, 105);
        if (calls.length === 2) return new Promise((resolve) => (resolveStalePoll = resolve));
        if (params.through_id === 105) return result(0, 105);
        if (params.after_id === 105) return result(5, 110);

        throw new Error('unexpected tracker request');
    });
    const firstGeneration = tracker.beginContext();
    tracker.initializeContext(filters, 100, firstGeneration);
    await tracker.checkForUpdates(filters);
    const stalePoll = tracker.checkForUpdates(filters);
    const refreshGeneration = tracker.beginContext();
    const refreshAcknowledgement = tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], refreshGeneration);

    resolveStalePoll(result(10, 110));
    await Promise.all([stalePoll, refreshAcknowledgement]);

    assert.equal(calls.length, 4);
    assert.equal(calls[2].through_id, 105);
    assert.equal(calls[3].after_id, 105);
    assert.deepEqual(tracker.getState(), {
        count: 5,
        importedId: 110,
        acknowledgedId: 105,
        displayedIds: [],
        initialized: true,
    });
});

test('failed post-refresh recount keeps the previous visible count and acknowledgement watermark', async () => {
    const calls = [];
    let resolveStalePoll;
    const tracker = new FeedNotificationTracker((params) => {
        calls.push(params);
        if (calls.length === 1) return result(10, 105);
        if (calls.length === 2) return new Promise((resolve) => (resolveStalePoll = resolve));
        if (params.through_id === 105) return result(0, 105);
        if (params.after_id === 105) throw new Error('post-snapshot recount failed');

        throw new Error('unexpected tracker request');
    });
    const firstGeneration = tracker.beginContext();
    tracker.initializeContext(filters, 100, firstGeneration);
    await tracker.checkForUpdates(filters);
    const stalePoll = tracker.checkForUpdates(filters);
    const refreshGeneration = tracker.beginContext();
    const refreshAcknowledgement = tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], refreshGeneration);

    resolveStalePoll(result(10, 110));
    await Promise.all([stalePoll, refreshAcknowledgement]);

    assert.equal(calls.length, 4);
    assert.deepEqual(tracker.getState(), {
        count: 10,
        importedId: 110,
        acknowledgedId: 100,
        displayedIds: [101, 102, 103, 104, 105],
        initialized: true,
    });
});

test('keeps an undisplayed eligible article pending after refresh acknowledgement', async () => {
    const { tracker, generation } = trackerWith(() => result(1, 105));

    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104], generation), true);
    assert.equal(tracker.getState().count, 1);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('a repeated refresh retries pending acknowledgement with the newly displayed article', async () => {
    let refresh = 0;
    const { tracker, generation } = trackerWith(() => {
        refresh++;

        return result(refresh === 1 ? 1 : 0, 105);
    });

    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104], generation), true);
    assert.equal(tracker.getState().count, 1);
    assert.equal(tracker.getState().acknowledgedId, 100);

    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], generation), true);
    assert.equal(tracker.getState().count, 0);
    assert.equal(tracker.getState().acknowledgedId, 105);
});

test('a newer overlapping acknowledgement reconciles the latest displayed IDs', async () => {
    const calls = [];
    let resolveFirst;
    const { tracker, generation } = trackerWith((params) => {
        calls.push(params);
        if (calls.length === 1) return new Promise((resolve) => (resolveFirst = resolve));

        return result(0, 105);
    });

    const firstAcknowledgement = tracker.acknowledgeDisplayed(105, filters, [101, 102, 103], generation);
    const latestAcknowledgement = tracker.acknowledgeDisplayed(105, filters, [104, 105], generation);
    await new Promise((resolve) => setImmediate(resolve));
    resolveFirst(result(2, 105));
    await Promise.all([firstAcknowledgement, latestAcknowledgement]);

    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].exclude_ids, [101, 102, 103, 104, 105]);
    assert.equal(tracker.getState().count, 0);
    assert.equal(tracker.getState().acknowledgedId, 105);
});

test('ignores overlapping poll requests and applies only the in-flight response', async () => {
    let resolveRequest;
    let callCount = 0;
    const pollingTracker = new FeedNotificationTracker(() => {
        callCount++;
        return new Promise((resolve) => (resolveRequest = resolve));
    });
    const generation = pollingTracker.beginContext();
    pollingTracker.initializeContext(filters, 100, generation);

    const first = pollingTracker.checkForUpdates(filters);
    const second = pollingTracker.checkForUpdates(filters);
    assert.equal(callCount, 1);
    resolveRequest(result(4, 104));
    await Promise.all([first, second]);

    assert.equal(pollingTracker.getState().count, 4);
});

test('keeps pending notices when scrolling triggers pagination at the acknowledged snapshot', async () => {
    const calls = [];
    const tracker = new FeedNotificationTracker(async (params, method) => {
        calls.push({ params, method });

        return params.after_id === 100 ? result(5, 105) : result(0, 100);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);

    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 5);

    // Fast document scrolling reaches the load-more observer, which asks the
    // tracker to acknowledge articles from the already-acknowledged snapshot.
    assert.equal(await tracker.acknowledgeDisplayed(100, filters, [80, 81, 82], generation), false);
    assert.equal(calls.length, 1);
    assert.equal(tracker.getState().count, 5);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('counts arrivals beyond an acknowledged older list snapshot before clearing the notice', async () => {
    const calls = [];
    let resolveRemaining;
    const tracker = new FeedNotificationTracker((params) => {
        calls.push(params);
        if (params.through_id === 105) return Promise.resolve(result(0, 110));
        if (params.after_id === 105) return new Promise((resolve) => (resolveRemaining = resolve));

        return Promise.resolve(result(10, 110));
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);

    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 10);

    const acknowledgement = tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], generation);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(calls.length, 3);
    assert.equal(calls[2].after_id, 105);
    assert.equal(tracker.getState().count, 10);
    assert.equal(tracker.getState().acknowledgedId, 100);

    resolveRemaining(result(5, 110));
    assert.equal(await acknowledgement, true);
    assert.equal(tracker.getState().count, 5);
    assert.equal(tracker.getState().acknowledgedId, 105);
});

test('keeps the prior count and watermark if the post-snapshot recount fails', async () => {
    const tracker = new FeedNotificationTracker(async (params) => {
        if (params.through_id === 105) return result(0, 110);
        if (params.after_id === 105) throw new Error('recount failed');

        return result(10, 110);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);

    await tracker.checkForUpdates(filters);
    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], generation), false);
    assert.equal(tracker.getState().count, 10);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('keeps an existing notice visible when a poll request fails', async () => {
    let shouldFail = false;
    const { tracker } = trackerWith(() => {
        if (shouldFail) throw new Error('poll failed');

        return result(4, 104);
    });

    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 4);

    shouldFail = true;
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 4);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('routine polls recompute pending arrivals without adding the same articles twice', async () => {
    const { tracker } = trackerWith(() => result(2, 102));

    await tracker.checkForUpdates(filters);
    await tracker.checkForUpdates(filters);

    assert.equal(tracker.getState().count, 2);
    assert.equal(tracker.getState().importedId, 102);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('bounded refresh keeps undisplayed page-two IDs pending; reload resets the in-memory baseline', async () => {
    const { tracker, generation } = trackerWith((params) => {
        const all = [101, 102, 103, 104].filter((id) => id > (params.after_id ?? 0) && id <= (params.through_id ?? 104));
        const displayed = new Set(params.exclude_ids ?? []);
        return result(all.filter((id) => !displayed.has(id)).length, params.through_id ?? 104);
    });

    // Publication-time sorting can put new IDs 102 and 103 on a later page.
    const firstPage = [101, 104];
    assert.equal(await tracker.acknowledgeDisplayed(104, filters, firstPage, generation), true);
    assert.equal(tracker.getState().count, 2);
    assert.equal(tracker.getState().acknowledgedId, 100);
    assert.equal(await tracker.acknowledgeDisplayed(104, filters, firstPage, generation), true);
    assert.equal(tracker.getState().count, 2);

    // A full page reload initializes a new in-memory tracker at the current max ID.
    const reloaded = new FeedNotificationTracker(async () => result(0, 104));
    const nextGeneration = reloaded.beginContext();
    reloaded.initializeContext(filters, 104, nextGeneration);
    assert.equal(reloaded.getState().count, 0);
    assert.equal(reloaded.getState().acknowledgedId, 104);
});

test('successful full display acknowledgement stays dismissed on unchanged polls, then reports later IDs', async () => {
    let latest = 105;
    const tracker = new FeedNotificationTracker(async (params) => {
        const after = Number(params.after_id ?? 0);
        const through = Number(params.through_id ?? latest);
        const excluded = new Set(params.exclude_ids ?? []);
        const count = Array.from({ length: Math.max(0, through - after) }, (_, i) => after + i + 1)
            .filter((id) => id <= latest && !excluded.has(id)).length;
        return result(count, Math.min(through, latest));
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);

    assert.equal(await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], generation), true);
    assert.equal(tracker.getState().acknowledgedId, 105);
    await tracker.checkForUpdates(filters);
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 0);

    latest = 106;
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 1);
    assert.equal(tracker.getState().acknowledgedId, 105);
});

test('mark-all reconciliation drops stale unread-only poll counts without advancing the display watermark', async () => {
    const calls = [];
    let resolveOldPoll;
    let callNumber = 0;
    const unreadFilters = { ...filters, unread_only: 1 };
    const tracker = new FeedNotificationTracker(async (params) => {
        calls.push(params);
        callNumber++;
        if (callNumber === 1) return result(5, 105);
        if (callNumber === 2) return new Promise((resolve) => { resolveOldPoll = resolve; });
        return result(params.after_id === 100 ? 0 : 0, 105);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(unreadFilters, 100, generation);
    await tracker.checkForUpdates(unreadFilters);
    assert.equal(tracker.getState().count, 5);
    const poll = tracker.checkForUpdates(unreadFilters);
    const reconcile = tracker.reconcileAfterMarkAll(unreadFilters);
    resolveOldPoll(result(5, 105)); // request began before Mark All changed is_read.
    await Promise.all([poll, reconcile]);

    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], { ...unreadFilters, after_id: 100, exclude_ids: [] });
    assert.deepEqual(tracker.getState(), { count: 0, importedId: 105, acknowledgedId: 100, displayedIds: [], initialized: true });
});

test('two scoped Mark All mutations during one unread-only recount discard the stale result and recount the latest state', async () => {
    const calls = [];
    const pending = [];
    const unreadFilters = { unread_only: 1 };
    const tracker = new FeedNotificationTracker(async (params) => {
        calls.push(params);
        if (calls.length === 1) return result(15, 115);
        return new Promise((resolve) => pending.push(resolve));
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(unreadFilters, 100, generation);
    await tracker.checkForUpdates(unreadFilters);

    const firstMarkAll = tracker.reconcileAfterMarkAll(unreadFilters);
    await new Promise((resolve) => setImmediate(resolve));
    const secondMarkAll = tracker.reconcileAfterMarkAll(unreadFilters);
    pending[0](result(10, 115)); // stale response after the second scoped mutation
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(calls.length, 3);
    pending[1](result(4, 115)); // authoritative recount after both mutations
    await Promise.all([firstMarkAll, secondMarkAll]);

    assert.equal(tracker.getState().count, 4);
    assert.equal(tracker.getState().acknowledgedId, 100);
    assert.equal(calls.length, 3); // no polling/retry loop without a new mutation
});

test('manual Refresh acknowledges a captured snapshot beyond the 15 to 10 to 10 page-two remainder', async () => {
    const calls = [];
    const tracker = new FeedNotificationTracker(async (params) => {
        calls.push(params);
        if (params.after_id === 100) {
            const displayed = new Set(params.exclude_ids ?? []);
            return result([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115].filter((id) => !displayed.has(id)).length, 115);
        }
        return result(0, 115);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 15);

    // Publication sorting puts only five new IDs on the refreshed first page.
    assert.equal(await tracker.acknowledgeDisplayed(115, filters, [111, 112, 113, 114, 115], generation), true);
    assert.equal(tracker.getState().count, 10);
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 10);
    assert.equal(tracker.getState().acknowledgedId, 100);

    // Successful refresh acknowledges every import through its captured ID,
    // independent of which cursor page contains those articles.
    assert.equal(await tracker.acknowledgeSnapshot(115, filters, generation), true);
    assert.equal(calls.at(-1).after_id, 115);
    assert.equal(tracker.getState().count, 0);
    assert.equal(tracker.getState().acknowledgedId, 115);

    // A repeated refresh with no imports is idempotent and remains dismissed.
    assert.equal(await tracker.acknowledgeSnapshot(115, filters, generation), true);
    assert.equal(tracker.getState().count, 0);
    assert.equal(tracker.getState().acknowledgedId, 115);
});

test('refresh acknowledgement preserves arrivals newer than its captured boundary and retries after failure', async () => {
    let fail = false;
    let latest = 115;
    const tracker = new FeedNotificationTracker(async (params) => {
        if (params.after_id === 100) return result(15, latest);
        if (fail) throw new Error('acknowledgement unavailable');
        return result(Math.max(0, latest - Number(params.after_id)), latest);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);
    await tracker.checkForUpdates(filters);
    latest = 116; // arrives after Refresh captured snapshot 115, before acknowledgement
    fail = true;
    assert.equal(await tracker.acknowledgeSnapshot(115, filters, generation), false);
    assert.equal(tracker.getState().acknowledgedId, 100);
    assert.equal(tracker.getState().count, 15);

    fail = false;
    assert.equal(await tracker.acknowledgeSnapshot(115, filters, generation), true);
    assert.equal(tracker.getState().acknowledgedId, 115);
    assert.equal(tracker.getState().importedId, 116);
    assert.equal(tracker.getState().count, 1);
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 1);
});

test('mark-all reconciliation waits for an in-flight display acknowledgement and preserves refresh success', async () => {
    const calls = [];
    let resolveAck;
    const tracker = new FeedNotificationTracker(async (params) => {
        calls.push(params);
        if (params.through_id === 105) return new Promise((resolve) => { resolveAck = resolve; });
        return result(0, 105);
    });
    const unreadFilters = { ...filters, unread_only: 1 };
    const generation = tracker.beginContext();
    tracker.initializeContext(unreadFilters, 100, generation);
    const ack = tracker.acknowledgeDisplayed(105, unreadFilters, [101, 102, 103, 104, 105], generation);
    await new Promise((resolve) => setImmediate(resolve));
    const reconcile = tracker.reconcileAfterMarkAll(unreadFilters);
    resolveAck(result(0, 105));
    assert.equal(await ack, true);
    await reconcile;

    assert.equal(calls.length, 2);
    assert.equal(tracker.getState().acknowledgedId, 105);
    assert.equal(tracker.getState().count, 0);
});

test('mark-all remains independent in regular mode and later articles still notify', async () => {
    let latest = 105;
    const tracker = new FeedNotificationTracker(async (params) => {
        const after = Number(params.after_id ?? 0);
        const excluded = new Set(params.exclude_ids ?? []);
        const count = Array.from({ length: Math.max(0, latest - after) }, (_, index) => after + index + 1)
            .filter((id) => !excluded.has(id)).length;
        return result(count, latest);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 5);

    // Successful Mark All reconciles the same ID-based count in non-unread-only mode.
    await tracker.reconcileAfterMarkAll(filters);
    assert.equal(tracker.getState().count, 5);
    assert.equal(tracker.getState().acknowledgedId, 100);

    await tracker.acknowledgeDisplayed(105, filters, [101, 102, 103, 104, 105], generation);
    latest = 106;
    await tracker.checkForUpdates(filters);
    assert.equal(tracker.getState().count, 1);
    assert.equal(tracker.getState().acknowledgedId, 105);
});

test('mark-all reconciliation respects current feed scope and does not erase unrelated notice counts', async () => {
    const scoped = { feed_id: 7 };
    const tracker = new FeedNotificationTracker(async (params) => result(params.feed_id === 7 ? 3 : 0, 104));
    const generation = tracker.beginContext();
    tracker.initializeContext(scoped, 100, generation);
    await tracker.checkForUpdates(scoped);
    assert.equal(tracker.getState().count, 3);
    await tracker.reconcileAfterMarkAll(scoped); // e.g. mark-all was scoped to feed 8
    assert.equal(tracker.getState().count, 3);
    assert.equal(tracker.getState().acknowledgedId, 100);
});

test('failed snapshot stays uninitialized and a later snapshot can recover', async () => {
    let shouldFail = true;
    const snapshotTracker = new FeedNotificationTracker(async () => {
        if (shouldFail) throw new Error('snapshot failed');
        return result(0, 150);
    });

    assert.equal(await snapshotTracker.captureSnapshot(filters), null);
    assert.equal(snapshotTracker.getState().initialized, false);
    assert.equal(snapshotTracker.getState().acknowledgedId, null);

    shouldFail = false;
    const snapshot = await snapshotTracker.captureSnapshot(filters);
    const generation = snapshotTracker.beginContext();
    snapshotTracker.initializeContext(filters, snapshot, generation);
    assert.equal(snapshotTracker.getState().acknowledgedId, 150);
});

test('does not fetch an unbounded list when snapshot capture fails', async () => {
    let listCalls = 0;
    const snapshot = await loadAtSnapshot(
        async () => null,
        async () => {
            listCalls++;

            return true;
        },
    );

    assert.equal(snapshot, null);
    assert.equal(listCalls, 0);
});

test('stale snapshot completion never starts a page loader or changes its loading flags', async () => {
    let currentGeneration = 'A';
    let resolveA;
    let resolveB;
    const loaderCalls = [];
    let loadingGeneration = null;
    const loadA = loadAtSnapshot(
        () => new Promise((resolve) => (resolveA = resolve)),
        async (snapshot) => {
            loaderCalls.push(['A', snapshot]);
            loadingGeneration = 'A';
            return true;
        },
        () => currentGeneration === 'A',
    );
    currentGeneration = 'B';
    const loadB = loadAtSnapshot(
        () => new Promise((resolve) => (resolveB = resolve)),
        async (snapshot) => {
            loaderCalls.push(['B', snapshot]);
            loadingGeneration = 'B';
            return true;
        },
        () => currentGeneration === 'B',
    );

    resolveB(200);
    assert.equal(await loadB, 200);
    resolveA(100);
    assert.equal(await loadA, null);
    assert.deepEqual(loaderCalls, [['B', 200]]);
    assert.equal(loadingGeneration, 'B');
});

test('refresh page retains a cursor from the new snapshot and dedupes later pages', () => {
    const oldArticles = [
        { id: 1, published_at: '2025-01-01T00:00:00Z' },
        { id: 2, published_at: '2025-01-02T00:00:00Z' },
    ];
    const twentyNewest = Array.from({ length: 20 }, (_, index) => ({
        id: 106 + index,
        published_at: `2025-02-${String(20 - index).padStart(2, '0')}T00:00:00Z`,
    }));
    const refreshed = mergeSnapshotPage(oldArticles, twentyNewest, 'snapshot-cursor-after-20');

    assert.equal(refreshed.nextCursor, 'snapshot-cursor-after-20');
    assert.equal(refreshed.items.length, 22);

    const remainingFive = Array.from({ length: 5 }, (_, index) => ({
        id: 101 + index,
        published_at: `2025-02-${String(5 - index).padStart(2, '0')}T00:00:00Z`,
    }));
    const nextPage = mergeArticlePages(refreshed.items, [...remainingFive, oldArticles[0]]);

    assert.equal(nextPage.length, 27);
    assert.equal(new Set(nextPage.map((article) => article.id)).size, 27);
});

test('posts large displayed-ID sets without query-string encoding', async () => {
    let captured;
    const tracker = new FeedNotificationTracker(async (params, method) => {
        captured = { params, method };
        return result(1, 1201);
    });
    const generation = tracker.beginContext();
    tracker.initializeContext(filters, 100, generation);
    const displayedIds = Array.from({ length: 1100 }, (_, index) => 101 + index);

    await tracker.acknowledgeDisplayed(1201, filters, displayedIds, generation);

    assert.equal(captured.method, 'POST');
    assert.equal(captured.params.exclude_ids.length, 1100);
    assert.ok(JSON.stringify(captured.params).length < 16_000);
});

test('stale context generation cannot acknowledge a newer context', async () => {
    const { tracker, generation } = trackerWith(() => result(0, 120));
    tracker.beginContext();

    assert.equal(await tracker.acknowledgeDisplayed(120, filters, [101], generation), false);
    assert.equal(tracker.getState().acknowledgedId, 100);
});
