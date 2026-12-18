import { computed, getCurrentInstance, onUnmounted, reactive } from 'vue';

export const ARTICLE_HIGHLIGHT_VISIBLE_MS = 10_000;
export const ARTICLE_HIGHLIGHT_FADE_MS = 5_000;
export const ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS = 60 * 60 * 1_000;

export class ArticleHighlightSnapshotBoundary {
    private value: number | null = null;

    initialize(snapshotId: number): void { this.value = snapshotId; }
    current(): number | null { return this.value; }
    commitSuccessfulRefresh(snapshotId: number, isCurrent: boolean): boolean {
        if (!isCurrent || this.value === null || snapshotId < this.value) return false;
        this.value = snapshotId;
        return true;
    }
}

type HighlightPhase = 'visible' | 'fading';
type HighlightRange = { afterId: number; throughId: number; expiresAt: number };

/** Snapshot-bounded, in-memory highlights. Visibility time starts only on viewport entry. */
export function createArticleHighlights(options: {
    observerFactory?: (callback: IntersectionObserverCallback) => Pick<IntersectionObserver, 'observe' | 'unobserve' | 'disconnect'>;
    now?: () => number;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
} = {}) {
    const now = options.now ?? Date.now;
    const setTimer = options.setTimer ?? setTimeout;
    const clearTimer = options.clearTimer ?? clearTimeout;
    const phases = reactive(new Map<number, HighlightPhase>());
    const ranges: HighlightRange[] = [];
    const dismissed = new Set<number>();
    const elements = new Map<number, Element>();
    const timers = new Map<number, ReturnType<typeof setTimeout>[]>();
    let observer: Pick<IntersectionObserver, 'observe' | 'unobserve' | 'disconnect'> | null = null;
    const rangeTimers: ReturnType<typeof setTimeout>[] = [];
    let disposed = false;

    function eligible(id: number): boolean {
        const timestamp = now();
        if (dismissed.has(id)) return false;
        for (let index = ranges.length - 1; index >= 0; index--) {
            const range = ranges[index];
            if (range.expiresAt <= timestamp) ranges.splice(index, 1);
            else if (id > range.afterId && id <= range.throughId) return true;
        }
        return false;
    }

    function clear(id: number): void {
        dismissed.add(id);
        const element = elements.get(id);
        if (element) observer?.unobserve(element);
        for (const timer of timers.get(id) ?? []) clearTimer(timer);
        timers.delete(id);
        phases.delete(id);
    }

    function start(id: number): void {
        if (disposed || !eligible(id) || phases.has(id)) return;
        phases.set(id, 'visible');
        const fade = setTimer(() => {
            if (phases.has(id)) phases.set(id, 'fading');
            const expire = setTimer(() => clear(id), ARTICLE_HIGHLIGHT_FADE_MS);
            timers.set(id, [...(timers.get(id) ?? []), expire]);
        }, ARTICLE_HIGHLIGHT_VISIBLE_MS);
        timers.set(id, [fade]);
    }

    if (options.observerFactory) {
        observer = options.observerFactory((entries) => {
            for (const entry of entries) {
                const id = Number((entry.target as HTMLElement).dataset.articleId);
                if (entry.isIntersecting && Number.isFinite(id)) start(id);
            }
        });
    } else if (typeof IntersectionObserver !== 'undefined') {
        observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const id = Number((entry.target as HTMLElement).dataset.articleId);
                if (entry.isIntersecting && Number.isFinite(id)) start(id);
            }
        });
    }

    function track(id: number, element: Element | null): void {
        const previous = elements.get(id);
        if (previous && previous !== element) observer?.unobserve(previous);
        if (!element) {
            elements.delete(id);
            return;
        }
        elements.set(id, element);
        if (eligible(id) && !phases.has(id)) observer?.observe(element);
    }

    function addSnapshotRange(afterId: number, throughId: number): void {
        if (throughId <= afterId) return;
        const range = { afterId, throughId, expiresAt: now() + ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS };
        ranges.push(range);
        rangeTimers.push(setTimer(() => {
            const index = ranges.indexOf(range);
            if (index >= 0) ranges.splice(index, 1);
        }, ARTICLE_HIGHLIGHT_ELIGIBILITY_TTL_MS));
        for (const [id, element] of elements) if (eligible(id) && !phases.has(id)) observer?.observe(element);
    }

    function dispose(): void {
        disposed = true;
        observer?.disconnect();
        for (const id of timers.keys()) clear(id);
        for (const timer of rangeTimers) clearTimer(timer);
        elements.clear();
        ranges.length = 0;
        dismissed.clear();
    }

    if (getCurrentInstance()) onUnmounted(dispose);

    return {
        phase: (id: number) => computed(() => phases.get(id) ?? null),
        eligible,
        track,
        addSnapshotRange,
        clear,
        dispose,
    };
}
