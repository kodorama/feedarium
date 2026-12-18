<script setup lang="ts">
import ReturnToTop from '@/components/ReturnToTop.vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TitleTooltip } from '@/components/ui/tooltip';
import { formatPublicationGroupLabel, formatPublicationTimestamp, publicationDayKey } from '@/composables/articlePublicationDate';
import { mergeArticlePages, mergeSnapshotPage } from '@/composables/feedArticlePages';
import { ArticleHighlightSnapshotBoundary, createArticleHighlights } from '@/composables/useArticleHighlights';
import { loadAtSnapshot } from '@/composables/feedNotificationTracker';
import { refreshAndScroll } from '@/composables/scrollAfterRefresh';
import { stripHtml, useArticleContent } from '@/composables/useArticleContent';
import { type FeedUpdateFilters, useFeedNotifications } from '@/composables/useFeedNotifications';
import { useFullBody } from '@/composables/useFullBody';
import { useNewsSearch } from '@/composables/useNewsSearch';
import { useReadStatus } from '@/composables/useReadStatus';
import { useSavedArticles } from '@/composables/useSavedArticles';
import { useViewPreferences } from '@/composables/useViewPreferences';
import AppLayout from '@/layouts/AppLayout.vue';
import axios from '@/lib/axios';
import { type BreadcrumbItem } from '@/types';
import { Head, usePage } from '@inertiajs/vue3';
import {
    AlignJustify,
    BookOpen,
    Bookmark,
    BookmarkCheck,
    CheckCheck,
    ChevronLeft,
    ChevronRight,
    Code2,
    ExternalLink,
    FileText,
    LayoutGrid,
    LayoutList,
    Loader2,
    Mail,
    MailOpen,
    RefreshCw,
    Rss,
    Search,
    Settings2,
    X,
} from 'lucide-vue-next';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const page = usePage();
const displayTimezone = page.props.timezone ?? 'UTC';
const { save, unsave, isSaving } = useSavedArticles();
const { newArticleCount, checkForUpdates, captureSnapshot, acknowledgeDisplayed, acknowledgeSnapshot, beginContext, initializeContext, reconcileAfterMarkAll } = useFeedNotifications();
const { readIds, markAllSignal, markAsRead, markAllAsRead, addReads, populateFromArticles } = useReadStatus();
const {
    searchQuery,
    searchResults,
    isSearching,
    isLoadingMoreSearch,
    hasSearched,
    searchHasMore,
    performSearch,
    loadMoreSearchResults,
    clearSearch,
} = useNewsSearch();
const { viewMode, gridColumns, gridClass } = useViewPreferences();
const { rawMode, getArticleContent, hasContent } = useArticleContent();
const { fetchFullBody, getCachedBody } = useFullBody();
const articleHighlights = createArticleHighlights();
const highlightSnapshotBoundary = new ArticleHighlightSnapshotBoundary();

const isSearchMode = computed(() => searchQuery.value.length >= 2);

const props = defineProps<{
    selectedFeedId?: number | null;
    selectedCategoryId?: number | null;
}>();

const breadcrumbs: BreadcrumbItem[] = [{ title: t('nav.feeds'), href: '/feeds' }];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface FeedMeta {
    id: number;
    name: string;
    favicon_url: string | null;
    hide_image_in_detail?: boolean;
}

interface Article {
    id: number;
    title: string;
    link: string;
    description: string | null;
    thumbnail_url: string | null;
    published_at: string | null;
    author: string | null;
    is_read: boolean;
    feed: FeedMeta;
}

interface SidebarEntry {
    id: number;
    name: string;
    disable_full_article_scraping?: boolean;
    hide_image_in_detail?: boolean;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const showUnreadOnly = ref(false);

const articles = ref<Article[]>([]);
const loading = ref(true);
const refreshing = ref(false);
const loadingMore = ref(false);
const nextCursor = ref<string | null>(null);
const listSnapshotId = ref<number | null>(null);
let contextGeneration = 0;
const contextLoading = ref(false);
const loadedFilterSignature = ref('');
const hasMore = computed(() => nextCursor.value !== null);

const savedIds = ref<Set<number>>(new Set());
const readerArticle = ref<Article | null>(null);
const selectedFeedId = ref<number | null>(props.selectedFeedId ?? null);
const selectedCategoryId = ref<number | null>(props.selectedCategoryId ?? null);

// Sidebar data for title resolution
const sidebarFeeds = computed(() => ((page.props as any).sidebarFeeds as SidebarEntry[]) ?? []);

// ---------------------------------------------------------------------------
// Per-feed customization modal (accessible from listing header on mobile)
// ---------------------------------------------------------------------------
const customizeOpen = ref(false);
const customizeScraping = ref(false);
const customizeHideImage = ref(false);
const customizeSaving = ref(false);
const customizeSaved = ref(false);

const selectedFeedEntry = computed<SidebarEntry | null>(() => sidebarFeeds.value.find((f) => f.id === selectedFeedId.value) ?? null);

function openFeedCustomize(): void {
    if (!selectedFeedEntry.value) return;
    customizeScraping.value = selectedFeedEntry.value.disable_full_article_scraping ?? false;
    customizeHideImage.value = selectedFeedEntry.value.hide_image_in_detail ?? false;
    customizeSaved.value = false;
    customizeOpen.value = true;
}

async function saveFeedCustomize(): Promise<void> {
    if (!selectedFeedEntry.value) return;
    customizeSaving.value = true;
    try {
        await axios.patch(`/api/feeds/${selectedFeedEntry.value.id}/customize`, {
            disable_full_article_scraping: customizeScraping.value,
            hide_image_in_detail: customizeHideImage.value,
        });
        // Optimistically update local sidebar entry
        const entry = sidebarFeeds.value.find((f) => f.id === selectedFeedEntry.value!.id);
        if (entry) {
            entry.disable_full_article_scraping = customizeScraping.value;
            entry.hide_image_in_detail = customizeHideImage.value;
        }
        customizeSaved.value = true;
        setTimeout(() => (customizeOpen.value = false), 900);
    } finally {
        customizeSaving.value = false;
    }
}
const sidebarCategories = computed(() => ((page.props as any).sidebarCategories as SidebarEntry[]) ?? []);

const pageTitle = computed<string>(() => {
    if (selectedFeedId.value) {
        return sidebarFeeds.value.find((f) => f.id === selectedFeedId.value)?.name ?? t('news.all_articles');
    }
    if (selectedCategoryId.value) {
        return sidebarCategories.value.find((c) => c.id === selectedCategoryId.value)?.name ?? t('news.all_articles');
    }
    return t('news.all_articles');
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(dateStr: string | null): string {
    return formatPublicationTimestamp(dateStr, { locale: page.props.locale, timeZone: displayTimezone, missingLabel: t('news.unknown_date') });
}

function articleHighlightPhase(id: number): string | null {
    return articleHighlights.phase(id).value;
}

function groupLabel(dayKey: string): string {
    const todayParts = new Intl.DateTimeFormat('en-CA', {
        timeZone: displayTimezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date());
    const today = Object.fromEntries(todayParts.map(({ type, value }) => [type, value]));
    const previousDate = new Date(Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day) - 1));
    const previous = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}-${String(previousDate.getUTCDate()).padStart(2, '0')}`;
    return formatPublicationGroupLabel(dayKey, publicationDayKey(new Date().toISOString(), displayTimezone) ?? '', previous, page.props.locale, {
        today: t('news.today'),
        yesterday: t('news.yesterday'),
        unknown: t('news.unknown_date'),
    });
}

// ---------------------------------------------------------------------------
// Grouped articles for display
// ---------------------------------------------------------------------------
const groupedArticles = computed(() => {
    const groups = new Map<string, Article[]>();
    for (const article of articles.value) {
        const key = publicationDayKey(article.published_at, displayTimezone) ?? '__unknown__';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(article);
    }
    return Array.from(groups.entries()).map(([key, items]) => ({
        key,
        label: groupLabel(key),
        items,
    }));
});

// ---------------------------------------------------------------------------
// Data fetching
// ---------------------------------------------------------------------------
async function loadArticles(
    reset = true,
    options: { filters: FeedUpdateFilters; generation: number; snapshotId?: number; preserveContent?: boolean } = {
        filters: updateFilters(),
        generation: contextGeneration,
        snapshotId: listSnapshotId.value ?? undefined,
    },
): Promise<boolean> {
    if (
        !reset &&
        (contextLoading.value ||
            loadingMore.value ||
            loading.value ||
            !hasMore.value ||
            loadedFilterSignature.value !== JSON.stringify(options.filters))
    )
        return false;

    if (reset) {
        if (options.preserveContent && articles.value.length > 0) refreshing.value = true;
        else loading.value = true;
    } else {
        loadingMore.value = true;
    }

    try {
        const params: Record<string, unknown> = { per_page: 20, ...options.filters };
        if (options.snapshotId !== undefined) params.snapshot_id = options.snapshotId;
        if (!reset && nextCursor.value) params.cursor = nextCursor.value;

        const res = await axios.get('/api/news', { params });
        if (options.generation !== contextGeneration) return false;
        const newArticles: Article[] = res.data.data;

        if (reset && options.preserveContent) {
            const page = mergeSnapshotPage(articles.value, newArticles, res.data.meta?.next_cursor ?? null);
            articles.value = page.items;
            nextCursor.value = page.nextCursor;
        } else if (reset) {
            articles.value = newArticles;
            nextCursor.value = res.data.meta?.next_cursor ?? null;
        } else {
            articles.value = mergeArticlePages(articles.value, newArticles);
            nextCursor.value = res.data.meta?.next_cursor ?? null;
        }

        if (reset && options.snapshotId !== undefined) listSnapshotId.value = options.snapshotId;
        populateFromArticles(newArticles);
        if (!reset && options.snapshotId !== undefined) {
            await nextTick();
            await acknowledgeDisplayed(
                options.snapshotId,
                options.filters,
                articles.value.map((article) => article.id),
                options.generation,
            );
        }
        return true;
    } catch {
        return false;
    } finally {
        if (options.generation === contextGeneration) {
            loading.value = false;
            loadingMore.value = false;
            if (!options.preserveContent) refreshing.value = false;
        }
    }
}

function updateFilters(): FeedUpdateFilters {
    return {
        ...(selectedFeedId.value !== null ? { feed_id: selectedFeedId.value } : {}),
        ...(selectedCategoryId.value !== null ? { category_id: selectedCategoryId.value } : {}),
        ...(showUnreadOnly.value ? { unread_only: 1 } : {}),
    };
}

async function loadCurrentContext(): Promise<void> {
    const filters = updateFilters();
    const generation = (contextGeneration = beginContext());
    contextLoading.value = true;
    const snapshotId = await loadAtSnapshot(
        () => captureSnapshot(filters),
        (id) => loadArticles(true, { filters, generation, snapshotId: id }),
        () => generation === contextGeneration,
    );
    if (generation !== contextGeneration) return;
    if (snapshotId === null) {
        loading.value = false;
        refreshing.value = false;
        contextLoading.value = false;

        return;
    }

    if (generation === contextGeneration) {
        await nextTick();
        initializeContext(filters, snapshotId, generation);
        highlightSnapshotBoundary.initialize(snapshotId);
        loadedFilterSignature.value = JSON.stringify(filters);
    }
    if (generation === contextGeneration) contextLoading.value = false;
}

// ---------------------------------------------------------------------------
// Prop watchers — reset on filter change
// ---------------------------------------------------------------------------
watch(
    () => props.selectedFeedId,
    (val) => {
        selectedFeedId.value = val ?? null;
        selectedCategoryId.value = null;
        void loadCurrentContext();
    },
);

watch(
    () => props.selectedCategoryId,
    (val) => {
        selectedCategoryId.value = val ?? null;
        selectedFeedId.value = null;
        void loadCurrentContext();
    },
);

watch(showUnreadOnly, () => void loadCurrentContext());

// Trigger debounced search whenever the query, active feed, or active category changes
watch([searchQuery, selectedCategoryId, selectedFeedId], ([q, catId, feedId]) => {
    performSearch(q, catId, feedId);
});

// ---------------------------------------------------------------------------
// Mark-all signal from sidebar
// ---------------------------------------------------------------------------
watch(markAllSignal, (sig) => {
    if (!sig) return;
    addReads(articles.value.map((a) => a.id));
    void reconcileAfterMarkAll(updateFilters());
    if (showUnreadOnly.value) {
        loadArticles(true);
    }
});

// ---------------------------------------------------------------------------
// Read / Save actions
// ---------------------------------------------------------------------------
async function toggleSave(article: Article): Promise<void> {
    if (savedIds.value.has(article.id)) {
        await unsave(article.id);
        savedIds.value.delete(article.id);
    } else {
        await save(article.id);
        savedIds.value.add(article.id);
    }
}

async function markAllVisible(): Promise<void> {
    const marked = await markAllAsRead({
        feedId: selectedFeedId.value ?? undefined,
        categoryId: selectedCategoryId.value ?? undefined,
    });
    if (!marked) return;
    addReads(articles.value.map((a) => a.id));
    if (showUnreadOnly.value) {
        await loadArticles(true);
    }
}

async function refresh(): Promise<void> {
    const filters = updateFilters();
    const previousSnapshotId = highlightSnapshotBoundary.current();
    const generation = (contextGeneration = beginContext());
    contextLoading.value = true;
    refreshing.value = true;
    const anchor = captureScrollAnchor();
    const refreshResult = await refreshAndScroll({
        capture: () => captureSnapshot(filters),
        load: async (snapshotId) => ((await loadArticles(true, { filters, generation, snapshotId, preserveContent: true })) ? snapshotId : null),
        acknowledge: async (snapshotId) => {
            await nextTick();
            restoreScrollAnchor(anchor);
            return acknowledgeSnapshot(snapshotId, filters, generation);
        },
        isCurrent: () => generation === contextGeneration,
        scrollTo: (options) => window.scrollTo(options),
        prefersReducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
    const snapshotId = refreshResult?.snapshotId ?? null;
    if (generation !== contextGeneration) return;
    if (snapshotId === null) {
        loading.value = false;
        refreshing.value = false;
        contextLoading.value = false;

        return;
    }

    if (previousSnapshotId !== null && highlightSnapshotBoundary.commitSuccessfulRefresh(snapshotId, generation === contextGeneration)) {
        articleHighlights.addSnapshotRange(previousSnapshotId, snapshotId);
    }

    if (generation === contextGeneration) {
        refreshing.value = false;
    }
    if (generation === contextGeneration) contextLoading.value = false;
}

function captureScrollAnchor(): { id: string; top: number } | null {
    const visible = Array.from(document.querySelectorAll<HTMLElement>('[data-article-id]')).find((item) => item.getBoundingClientRect().bottom > 0);

    return visible?.dataset.articleId ? { id: visible.dataset.articleId, top: visible.getBoundingClientRect().top } : null;
}

function restoreScrollAnchor(anchor: { id: string; top: number } | null): void {
    if (!anchor) return;
    const element = document.querySelector<HTMLElement>(`[data-article-id="${anchor.id}"]`);
    if (element) window.scrollBy(0, element.getBoundingClientRect().top - anchor.top);
}

// ---------------------------------------------------------------------------
// Article reader modal
// ---------------------------------------------------------------------------
const readerIndex = computed(() => (readerArticle.value ? articles.value.findIndex((a) => a.id === readerArticle.value!.id) : -1));

// Full body toggle state — resets on each new article
const showFullBody = ref(false);
const fullBodyContent = ref<string | null | undefined>(undefined);
const loadingFullBody = ref(false);

watch(readerArticle, (article) => {
    showFullBody.value = false;
    fullBodyContent.value = article ? getCachedBody(article.id) : undefined;
});

async function toggleFullBody(): Promise<void> {
    if (!readerArticle.value) return;
    showFullBody.value = !showFullBody.value;
    if (showFullBody.value && fullBodyContent.value === undefined) {
        loadingFullBody.value = true;
        try {
            fullBodyContent.value = await fetchFullBody(readerArticle.value.id);
        } finally {
            loadingFullBody.value = false;
        }
    }
}

function openReader(article: Article): void {
    articleHighlights.clear(article.id);
    readerArticle.value = article;
    markAsRead(article.id, article.feed.id);
}

function goToPrev(): void {
    if (readerIndex.value > 0) openReader(articles.value[readerIndex.value - 1]);
}

function goToNext(): void {
    if (readerIndex.value >= 0 && readerIndex.value < articles.value.length - 1) openReader(articles.value[readerIndex.value + 1]);
}

// Keyboard navigation
function onKeyDown(e: KeyboardEvent): void {
    if (!readerArticle.value) return;
    if (e.key === 'ArrowLeft') goToPrev();
    else if (e.key === 'ArrowRight') goToNext();
    else if (e.key === 'Escape') readerArticle.value = null;
    else if (e.key === 'f' || e.key === 'F') toggleFullBody();
}

let updatePoll: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
    void loadCurrentContext();
    updatePoll = setInterval(() => {
        if (!isSearchMode.value && !contextLoading.value) {
            const filters = updateFilters();
            if (loadedFilterSignature.value !== JSON.stringify(filters)) void loadCurrentContext();
            else void checkForUpdates(filters);
        }
    }, 30_000);
    window.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
    if (updatePoll !== null) clearInterval(updatePoll);
    loadMoreObserver?.disconnect();
    window.removeEventListener('keydown', onKeyDown);
});

// ---------------------------------------------------------------------------
// Load-more auto-trigger — observe the button element itself
// ---------------------------------------------------------------------------
const loadMoreBtn = ref<HTMLElement | null>(null);
let loadMoreObserver: IntersectionObserver | null = null;

function setupLoadMoreObserver(): void {
    loadMoreObserver?.disconnect();
    if (!loadMoreBtn.value) return;
    loadMoreObserver = new IntersectionObserver(
        (entries) => {
            if (entries[0].isIntersecting && hasMore.value && !loadingMore.value && !loading.value) {
                loadArticles(false);
            }
        },
        { rootMargin: '100px' },
    );
    loadMoreObserver.observe(loadMoreBtn.value);
}

// Re-attach whenever the button mounts / unmounts (driven by v-if)
watch(loadMoreBtn, (btn) => {
    if (btn) {
        setupLoadMoreObserver();
    } else {
        loadMoreObserver?.disconnect();
    }
});
</script>

<template>
    <Head :title="pageTitle" />
    <AppLayout :breadcrumbs="breadcrumbs">
        <!-- ── Sticky feed toolbar and notice ─────────────────────────────── -->
        <div class="sticky top-0 z-10">
            <div
                data-slot="feed-toolbar-row"
                class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm md:flex-nowrap md:px-6"
            >
                <!-- Title: always the first item -->
                <h1 class="order-1 shrink-0 truncate text-xl font-bold">{{ pageTitle }}</h1>

                <!-- Actions: sit right of title on mobile (order-2 + ml-auto), end of row on md+ (order-3) -->
                <div class="order-2 ml-auto flex shrink-0 items-center gap-1.5 md:order-3 md:ml-0">
                    <!-- Show unread only / Show all toggle -->
                    <TitleTooltip :title="showUnreadOnly ? t('general.show_all') : t('general.show_unread_only')">
                        <button
                            @click="showUnreadOnly = !showUnreadOnly"
                            :class="[
                                'cursor-pointer rounded-lg p-1.5 transition-colors',
                                showUnreadOnly
                                    ? 'bg-primary/10 text-primary hover:bg-primary/20'
                                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                            ]"
                            :aria-label="showUnreadOnly ? t('general.show_all') : t('general.show_unread_only')"
                        >
                            <MailOpen v-if="showUnreadOnly" class="h-4 w-4" />
                            <Mail v-else class="h-4 w-4" />
                        </button>
                    </TitleTooltip>

                    <!-- Mark all as read -->
                    <TitleTooltip :title="t('general.mark_all_read')">
                        <button
                            @click="markAllVisible"
                            class="cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            :aria-label="t('general.mark_all_read')"
                        >
                            <CheckCheck class="h-4 w-4" />
                        </button>
                    </TitleTooltip>

                    <!-- Feed customize — only shown when a specific feed is active -->
                    <TitleTooltip v-if="selectedFeedId" :title="t('feeds.customize')">
                        <button
                            @click="openFeedCustomize"
                            class="cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            :aria-label="t('feeds.customize')"
                        >
                            <Settings2 class="h-4 w-4" />
                        </button>
                    </TitleTooltip>

                    <!-- View-mode toggle -->
                    <div class="flex items-center gap-0.5 rounded-lg border border-border p-1">
                        <TitleTooltip :title="t('general.list_view')">
                            <button
                                @click="viewMode = 'list'"
                                :class="[
                                    'cursor-pointer rounded p-1.5 transition-colors',
                                    viewMode === 'list' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                                ]"
                                :aria-label="t('general.list_view')"
                            >
                                <LayoutList class="h-4 w-4" />
                            </button>
                        </TitleTooltip>
                        <TitleTooltip :title="t('general.compact_view')">
                            <button
                                @click="viewMode = 'compact'"
                                :class="[
                                    'cursor-pointer rounded p-1.5 transition-colors',
                                    viewMode === 'compact' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                                ]"
                                :aria-label="t('general.compact_view')"
                            >
                                <AlignJustify class="h-4 w-4" />
                            </button>
                        </TitleTooltip>
                        <TitleTooltip :title="t('general.grid_view')">
                            <button
                                @click="viewMode = 'grid'"
                                :class="[
                                    'cursor-pointer rounded p-1.5 transition-colors',
                                    viewMode === 'grid' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                                ]"
                                :aria-label="t('general.grid_view')"
                            >
                                <LayoutGrid class="h-4 w-4" />
                            </button>
                        </TitleTooltip>

                        <!-- Column count — only visible in grid mode, numbers hidden on mobile portrait -->
                        <template v-if="viewMode === 'grid'">
                            <div class="mx-1 h-4 w-px shrink-0 bg-border max-sm:hidden sm:block" />
                            <TitleTooltip v-for="col in [2, 3, 4]" :key="col" :title="`${col} ${t('general.columns')}`">
                                <button
                                    @click="gridColumns = col"
                                    :class="[
                                        'min-w-6 cursor-pointer rounded p-1.5 text-xs font-semibold transition-colors max-sm:hidden sm:inline-flex',
                                        gridColumns === col ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                                    ]"
                                >
                                    {{ col }}
                                </button>
                            </TitleTooltip>
                        </template>
                    </div>
                </div>

                <!-- Search: full-width below title on mobile/tablet portrait, inline on md+ -->
                <div class="relative order-3 flex w-full min-w-0 items-center md:order-2 md:max-w-xs md:flex-1">
                    <Search class="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-foreground" />
                    <input
                        v-model="searchQuery"
                        type="text"
                        :placeholder="t('news.search_placeholder')"
                        class="h-8 w-full rounded-lg border border-border bg-muted/40 pr-8 pl-8 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                    <TitleTooltip v-if="searchQuery" :title="t('general.clear_search')">
                        <button @click="clearSearch" class="absolute right-2 cursor-pointer text-muted-foreground hover:text-foreground">
                            <X class="h-3.5 w-3.5" />
                        </button>
                    </TitleTooltip>
                </div>
            </div>

            <div data-slot="feed-notification-row" class="px-4 md:px-6">
                <Transition
                    enter-active-class="transition-[opacity,transform] duration-[250ms] ease-out motion-reduce:transition-none"
                    enter-from-class="-translate-y-2 opacity-0 motion-reduce:translate-y-0"
                    enter-to-class="translate-y-0 opacity-100"
                    leave-active-class="transition-[opacity,transform] duration-[250ms] ease-in motion-reduce:transition-none"
                    leave-from-class="translate-y-0 opacity-100"
                    leave-to-class="-translate-y-2 opacity-0 motion-reduce:translate-y-0"
                >
                    <div
                        v-if="newArticleCount > 0 && !isSearchMode && loadedFilterSignature === JSON.stringify(updateFilters())"
                        key="new-articles"
                        class="pointer-events-auto mx-auto mt-2 flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/15 bg-background/95 px-3 py-2 text-sm text-foreground shadow-lg backdrop-blur-md"
                    >
                        <span role="status" aria-live="polite" aria-atomic="true" class="min-w-0 flex-1">
                            {{ t('news.new_available', { count: newArticleCount }) }}
                        </span>
                        <button
                            type="button"
                            @click="refresh"
                            :disabled="loading || refreshing"
                            class="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60"
                        >
                            <RefreshCw class="h-4 w-4" /> {{ t('general.refresh') }}
                        </button>
                    </div>
                </Transition>
            </div>
        </div>

        <!-- Main article content flows with the document. -->
        <div class="px-4 py-4 md:px-6">
            <!-- ── Search results ──────────────────────────────────────── -->
            <template v-if="isSearchMode">
                <div v-if="isSearching" class="py-12 text-center text-muted-foreground">{{ t('news.searching') }}</div>

                <div v-else-if="hasSearched && searchResults.length === 0" class="py-12 text-center text-muted-foreground">
                    <Search class="mx-auto mb-3 h-10 w-10 opacity-40" />
                    <p>{{ t('news.no_search_results') }}</p>
                </div>

                <ul v-else-if="searchResults.length > 0" :class="viewMode === 'grid' ? gridClass : 'space-y-3'">
                    <li
                        v-for="article in searchResults"
                        :key="article.id"
                        :data-article-id="article.id"
                        :ref="(element) => articleHighlights.track(article.id, element as Element | null)"
                        @click="openReader(article)"
                        :class="[
                            'relative cursor-pointer rounded-xl border border-border bg-card shadow-sm transition hover:shadow-md',
                            articleHighlightPhase(article.id) === 'visible' ? 'article-highlight-visible' : articleHighlightPhase(article.id) === 'fading' ? 'article-highlight-fading' : '',
                            viewMode === 'grid' ? 'flex flex-col overflow-hidden' : 'flex gap-4 p-4',
                        ]"
                    >
                        <span v-if="articleHighlightPhase(article.id)" class="article-highlight-badge" aria-hidden="true">{{ t('news.new_badge') }}</span>
                        <template v-if="viewMode !== 'compact'">
                            <img
                                v-if="article.thumbnail_url"
                                :src="article.thumbnail_url"
                                :alt="article.title"
                                loading="lazy"
                                referrerpolicy="no-referrer"
                                :class="
                                    viewMode === 'grid'
                                        ? 'h-44 w-full shrink-0 object-cover'
                                        : 'h-20 w-32 shrink-0 rounded-lg object-cover sm:h-24 sm:w-36'
                                "
                                @error="($event.target as HTMLImageElement).style.display = 'none'"
                            />
                            <div
                                v-else
                                :class="[
                                    'flex shrink-0 items-center justify-center bg-linear-to-br from-muted/60 to-muted',
                                    viewMode === 'grid' ? 'h-44 w-full' : 'h-20 w-32 rounded-lg sm:h-24 sm:w-36',
                                ]"
                            >
                                <img
                                    v-if="article.feed?.favicon_url"
                                    :src="article.feed.favicon_url"
                                    loading="lazy"
                                    referrerpolicy="no-referrer"
                                    class="h-8 w-8 rounded-sm object-contain opacity-40"
                                    alt=""
                                    @error="($event.target as HTMLImageElement).style.display = 'none'"
                                />
                                <Rss v-else class="h-8 w-8 text-muted-foreground/30" />
                            </div>
                        </template>

                        <div :class="['flex min-w-0 flex-1 flex-col gap-1', viewMode === 'grid' ? 'p-4' : '']">
                            <span
                                :class="[
                                    'line-clamp-2 leading-snug font-semibold transition-colors',
                                    readIds.has(article.id) ? 'text-muted-foreground' : '',
                                ]"
                            >
                                {{ article.title }}
                            </span>
                            <p v-if="article.description" class="line-clamp-2 text-sm text-muted-foreground">
                                {{ stripHtml(article.description) }}
                            </p>
                            <div class="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
                                <div class="flex min-w-0 items-center gap-3">
                                    <span class="flex min-w-0 items-center gap-1.5">
                                        <img
                                            v-if="article.feed?.favicon_url"
                                            :src="article.feed.favicon_url"
                                            referrerpolicy="no-referrer"
                                            class="h-3.5 w-3.5 shrink-0 rounded-sm object-contain"
                                            @error="($event.target as HTMLImageElement).style.display = 'none'"
                                            alt=""
                                        />
                                        <Rss v-else class="h-3 w-3 shrink-0" />
                                        <span :class="['truncate', viewMode === 'grid' ? 'max-w-32' : 'max-w-28 sm:max-w-none']">{{
                                            article.feed?.name
                                        }}</span>
                                    </span>
                                    <span class="shrink-0">{{ formatDate(article.published_at) }}</span>
                                </div>
                                <div class="flex shrink-0 items-center gap-2">
                                    <TitleTooltip :title="t('general.read_more')">
                                        <a
                                            :href="article.link"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            class="flex cursor-pointer items-center gap-1 hover:text-foreground"
                                            @click.stop
                                        >
                                            <ExternalLink class="h-4 w-4" />
                                        </a>
                                    </TitleTooltip>
                                    <TitleTooltip :title="savedIds.has(article.id) ? t('general.remove_saved') : t('general.read_later')">
                                        <button
                                            @click.stop="toggleSave(article)"
                                            :disabled="isSaving(article.id)"
                                            class="flex cursor-pointer items-center gap-1 transition-colors hover:text-primary disabled:cursor-not-allowed"
                                        >
                                            <BookmarkCheck v-if="savedIds.has(article.id)" class="h-4 w-4 text-primary" />
                                            <Bookmark v-else class="h-4 w-4" />
                                        </button>
                                    </TitleTooltip>
                                </div>
                            </div>
                        </div>
                    </li>
                </ul>

                <!-- Search skeleton while loading more -->
                <div v-if="isLoadingMoreSearch" :class="['mt-4', viewMode === 'grid' ? gridClass : 'space-y-3']">
                    <div
                        v-for="n in 4"
                        :key="n"
                        :class="[
                            'animate-pulse overflow-hidden rounded-xl border border-border bg-card',
                            viewMode !== 'grid' ? 'flex gap-4 p-4' : '',
                        ]"
                    >
                        <div
                            v-if="viewMode !== 'compact'"
                            :class="viewMode === 'grid' ? 'h-40 w-full bg-muted' : 'h-20 w-32 shrink-0 rounded-lg bg-muted'"
                        />
                        <div :class="['space-y-2', viewMode === 'grid' ? 'p-4' : 'flex-1']">
                            <div class="h-4 w-3/4 rounded bg-muted" />
                            <div class="h-3 w-full rounded bg-muted" />
                            <div class="h-3 w-1/2 rounded bg-muted" />
                        </div>
                    </div>
                </div>

                <!-- Search Load More -->
                <div v-if="searchHasMore && !isSearching && !isLoadingMoreSearch" class="mt-6 flex justify-center">
                    <button
                        @click="loadMoreSearchResults()"
                        class="cursor-pointer rounded-lg border border-border bg-card px-6 py-2.5 text-sm font-medium text-muted-foreground shadow-sm transition hover:bg-muted hover:text-foreground"
                    >
                        {{ t('general.load_more') }}
                    </button>
                </div>
            </template>
            <!-- end search results -->

            <!-- ── Regular feed ────────────────────────────────────────── -->
            <template v-else>
                <div v-if="loading" class="py-12 text-center text-muted-foreground">{{ t('general.loading') }}</div>

                <div v-else-if="articles.length === 0" class="py-12 text-center text-muted-foreground">
                    <Rss class="mx-auto mb-3 h-10 w-10 opacity-40" />
                    <p>{{ t('general.no_results') }}</p>
                </div>

                <!-- Article groups by date -->
                <template v-else v-for="group in groupedArticles" :key="group.key">
                    <h2 class="mt-6 mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase first:mt-0">
                        {{ group.label }}
                    </h2>

                    <ul :class="viewMode === 'grid' ? gridClass : 'space-y-3'">
                        <li
                            v-for="article in group.items"
                            :key="article.id"
                            :data-article-id="article.id"
                            :ref="(element) => articleHighlights.track(article.id, element as Element | null)"
                            @click="openReader(article)"
                            :class="[
                                'relative cursor-pointer rounded-xl border border-border bg-card shadow-sm transition hover:shadow-md',
                                articleHighlightPhase(article.id) === 'visible' ? 'article-highlight-visible' : articleHighlightPhase(article.id) === 'fading' ? 'article-highlight-fading' : '',
                                viewMode === 'grid' ? 'flex flex-col overflow-hidden' : 'flex gap-4 p-4',
                            ]"
                        >
                            <span v-if="articleHighlightPhase(article.id)" class="article-highlight-badge" aria-hidden="true">{{ t('news.new_badge') }}</span>
                            <!-- Thumbnail or placeholder — hidden in compact mode -->
                            <template v-if="viewMode !== 'compact'">
                                <img
                                    v-if="article.thumbnail_url"
                                    :src="article.thumbnail_url"
                                    :alt="article.title"
                                    loading="lazy"
                                    referrerpolicy="no-referrer"
                                    :class="
                                        viewMode === 'grid'
                                            ? 'h-44 w-full shrink-0 object-cover'
                                            : 'h-20 w-32 shrink-0 rounded-lg object-cover sm:h-24 sm:w-36'
                                    "
                                    @error="($event.target as HTMLImageElement).style.display = 'none'"
                                />
                                <div
                                    v-else
                                    :class="[
                                        'flex shrink-0 items-center justify-center bg-linear-to-br from-muted/60 to-muted',
                                        viewMode === 'grid' ? 'h-44 w-full' : 'h-20 w-32 rounded-lg sm:h-24 sm:w-36',
                                    ]"
                                >
                                    <img
                                        v-if="article.feed?.favicon_url"
                                        :src="article.feed.favicon_url"
                                        loading="lazy"
                                        referrerpolicy="no-referrer"
                                        class="h-8 w-8 rounded-sm object-contain opacity-40"
                                        alt=""
                                        @error="($event.target as HTMLImageElement).style.display = 'none'"
                                    />
                                    <Rss v-else class="h-8 w-8 text-muted-foreground/30" />
                                </div>
                            </template>

                            <!-- Content -->
                            <div :class="['flex min-w-0 flex-1 flex-col gap-1', viewMode === 'grid' ? 'p-4' : '']">
                                <span
                                    :class="[
                                        'line-clamp-2 leading-snug font-semibold transition-colors',
                                        readIds.has(article.id) ? 'text-muted-foreground' : '',
                                    ]"
                                >
                                    {{ article.title }}
                                </span>
                                <p v-if="article.description" class="line-clamp-2 text-sm text-muted-foreground">
                                    {{ stripHtml(article.description) }}
                                </p>
                                <div class="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
                                    <div class="flex min-w-0 items-center gap-3">
                                        <span class="flex min-w-0 items-center gap-1.5">
                                            <img
                                                v-if="article.feed?.favicon_url"
                                                :src="article.feed.favicon_url"
                                                referrerpolicy="no-referrer"
                                                class="h-3.5 w-3.5 shrink-0 rounded-sm object-contain"
                                                @error="($event.target as HTMLImageElement).style.display = 'none'"
                                                alt=""
                                            />
                                            <Rss v-else class="h-3 w-3 shrink-0" />
                                            <span :class="['truncate', viewMode === 'grid' ? 'max-w-32' : 'max-w-28 sm:max-w-none']">{{
                                                article.feed?.name
                                            }}</span>
                                        </span>
                                        <span class="shrink-0">{{ formatDate(article.published_at) }}</span>
                                    </div>
                                    <div class="flex shrink-0 items-center gap-2">
                                        <TitleTooltip :title="t('general.read_more')">
                                            <a
                                                :href="article.link"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                class="flex cursor-pointer items-center gap-1 hover:text-foreground"
                                                @click.stop
                                            >
                                                <ExternalLink class="h-4 w-4" />
                                            </a>
                                        </TitleTooltip>
                                        <TitleTooltip :title="savedIds.has(article.id) ? t('general.remove_saved') : t('general.read_later')">
                                            <button
                                                @click.stop="toggleSave(article)"
                                                :disabled="isSaving(article.id)"
                                                class="flex cursor-pointer items-center gap-1 transition-colors hover:text-primary disabled:cursor-not-allowed"
                                            >
                                                <BookmarkCheck v-if="savedIds.has(article.id)" class="h-4 w-4 text-primary" />
                                                <Bookmark v-else class="h-4 w-4" />
                                            </button>
                                        </TitleTooltip>
                                    </div>
                                </div>
                            </div>
                        </li>
                    </ul>
                </template>

                <!-- Skeleton cards while loading more -->
                <div v-if="loadingMore" :class="['mt-4', viewMode === 'grid' ? gridClass : 'space-y-3']">
                    <div
                        v-for="n in 4"
                        :key="n"
                        :class="[
                            'animate-pulse overflow-hidden rounded-xl border border-border bg-card',
                            viewMode !== 'grid' ? 'flex gap-4 p-4' : '',
                        ]"
                    >
                        <div
                            v-if="viewMode !== 'compact'"
                            :class="viewMode === 'grid' ? 'h-40 w-full bg-muted' : 'h-20 w-32 shrink-0 rounded-lg bg-muted'"
                        />
                        <div :class="['space-y-2', viewMode === 'grid' ? 'p-4' : 'flex-1']">
                            <div class="h-4 w-3/4 rounded bg-muted" />
                            <div class="h-3 w-full rounded bg-muted" />
                            <div class="h-3 w-1/2 rounded bg-muted" />
                        </div>
                    </div>
                </div>

                <!-- Load More button -->
                <div ref="loadMoreBtn" v-if="hasMore && !loadingMore && !loading" class="mt-6 flex justify-center">
                    <button
                        @click="loadArticles(false)"
                        class="cursor-pointer rounded-lg border border-border bg-card px-6 py-2.5 text-sm font-medium text-muted-foreground shadow-sm transition hover:bg-muted hover:text-foreground"
                    >
                        {{ t('general.load_more') }}
                    </button>
                </div>
            </template>
            <!-- end regular feed -->
        </div>

        <!-- ── Feed Customization Modal ─────────────────────────────────────── -->
        <Dialog v-model:open="customizeOpen">
            <DialogContent class="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle
                        >{{ t('feeds.customize_title') }}<template v-if="selectedFeedEntry"> — {{ selectedFeedEntry.name }}</template></DialogTitle
                    >
                </DialogHeader>

                <div class="space-y-5 py-2">
                    <div class="flex items-start gap-3">
                        <input
                            id="idx-customize-disable-scraping"
                            v-model="customizeScraping"
                            type="checkbox"
                            class="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border accent-primary"
                        />
                        <label for="idx-customize-disable-scraping" class="cursor-pointer space-y-0.5">
                            <span class="block text-sm leading-snug font-medium">{{ t('feeds.disable_scraping_label') }}</span>
                            <span class="block text-xs text-muted-foreground">{{ t('feeds.disable_scraping_desc') }}</span>
                        </label>
                    </div>
                    <div class="flex items-start gap-3">
                        <input
                            id="idx-customize-hide-image"
                            v-model="customizeHideImage"
                            type="checkbox"
                            class="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border accent-primary"
                        />
                        <label for="idx-customize-hide-image" class="cursor-pointer space-y-0.5">
                            <span class="block text-sm leading-snug font-medium">{{ t('feeds.hide_image_label') }}</span>
                            <span class="block text-xs text-muted-foreground">{{ t('feeds.hide_image_desc') }}</span>
                        </label>
                    </div>
                </div>

                <div class="flex items-center justify-between gap-3 pt-2">
                    <span v-if="customizeSaved" class="text-xs text-green-600 dark:text-green-400">{{ t('feeds.customize_saved') }}</span>
                    <span v-else class="flex-1" />
                    <div class="flex gap-2">
                        <button
                            type="button"
                            class="cursor-pointer rounded-lg border border-border px-4 py-1.5 text-sm hover:bg-muted"
                            @click="customizeOpen = false"
                        >
                            {{ t('general.cancel') }}
                        </button>
                        <button
                            type="button"
                            :disabled="customizeSaving"
                            class="cursor-pointer rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
                            @click="saveFeedCustomize"
                        >
                            {{ customizeSaving ? t('general.loading') : t('general.save') }}
                        </button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>

        <!-- ── Article reader modal (gallery style) ──────────────────────── -->
        <Teleport to="body">
            <div
                v-if="readerArticle"
                class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm md:p-6"
                @click.self="readerArticle = null"
            >
                <div class="flex w-full max-w-3xl items-center gap-2 md:gap-3">
                    <!-- Prev arrow -->
                    <TitleTooltip :title="t('general.previous')" side="right">
                        <button
                            @click.stop="goToPrev"
                            :disabled="readerIndex <= 0"
                            class="shrink-0 cursor-pointer rounded-full bg-background/90 p-2.5 shadow-lg backdrop-blur-sm transition hover:bg-background disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            <ChevronLeft class="h-5 w-5" />
                        </button>
                    </TitleTooltip>

                    <!-- Modal panel -->
                    <div class="max-h-[90vh] min-w-0 flex-1 overflow-y-auto rounded-xl border border-border bg-background shadow-2xl" @click.stop>
                        <!-- Modal header -->
                        <div
                            class="sticky top-0 z-30 flex items-start justify-between gap-4 rounded-t-xl border-b border-border bg-background/95 px-5 py-4 backdrop-blur-sm"
                        >
                            <div class="min-w-0">
                                <h2 class="text-base leading-snug font-bold">
                                    <a :href="readerArticle.link" target="_blank" rel="noopener noreferrer" class="hover:underline">{{
                                        readerArticle.title
                                    }}</a>
                                </h2>
                                <div class="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
                                    <span class="flex items-center gap-1.5">
                                        <img
                                            v-if="readerArticle.feed?.favicon_url"
                                            :src="readerArticle.feed.favicon_url"
                                            referrerpolicy="no-referrer"
                                            class="h-3.5 w-3.5 rounded-sm object-contain"
                                            @error="($event.target as HTMLImageElement).style.display = 'none'"
                                            alt=""
                                        />
                                        <Rss v-else class="h-3 w-3" />
                                        {{ readerArticle.feed?.name }}
                                    </span>
                                    <span>{{ formatDate(readerArticle.published_at) }}</span>
                                    <span v-if="readerArticle.author">{{ t('news.by') }} {{ readerArticle.author }}</span>
                                </div>
                            </div>
                            <div class="flex shrink-0 items-center gap-1">
                                <!-- Full body toggle -->
                                <TitleTooltip :title="showFullBody ? t('news.switch_to_description') : t('news.switch_to_full_body')">
                                    <button
                                        @click="toggleFullBody"
                                        :class="[
                                            'cursor-pointer rounded-lg p-1.5 transition-colors',
                                            showFullBody
                                                ? 'bg-primary/10 text-primary hover:bg-primary/20'
                                                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                                        ]"
                                    >
                                        <BookOpen class="h-4 w-4" />
                                    </button>
                                </TitleTooltip>
                                <!-- Raw mode toggle -->
                                <TitleTooltip :title="rawMode ? t('news.switch_to_formatted') : t('news.switch_to_raw')">
                                    <button
                                        @click="rawMode = !rawMode"
                                        :class="[
                                            'cursor-pointer rounded-lg p-1.5 transition-colors',
                                            rawMode
                                                ? 'bg-primary/10 text-primary hover:bg-primary/20'
                                                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                                        ]"
                                    >
                                        <Code2 v-if="rawMode" class="h-4 w-4" />
                                        <FileText v-else class="h-4 w-4" />
                                    </button>
                                </TitleTooltip>
                                <TitleTooltip :title="t('general.close')">
                                    <button @click="readerArticle = null" class="shrink-0 cursor-pointer rounded-lg p-1.5 hover:bg-muted">
                                        <X class="h-5 w-5" />
                                    </button>
                                </TitleTooltip>
                            </div>
                        </div>

                        <!-- Modal body -->
                        <div class="px-5 py-5">
                            <img
                                v-if="readerArticle.thumbnail_url && !readerArticle.feed?.hide_image_in_detail"
                                :src="readerArticle.thumbnail_url"
                                :alt="readerArticle.title"
                                loading="lazy"
                                referrerpolicy="no-referrer"
                                class="mb-4 max-h-56 w-full rounded-lg object-cover"
                                @error="($event.target as HTMLImageElement).style.display = 'none'"
                            />

                            <!-- Full body view -->
                            <template v-if="showFullBody">
                                <div v-if="loadingFullBody" class="flex items-center gap-2 text-sm text-muted-foreground">
                                    <Loader2 class="h-4 w-4 animate-spin" />
                                    {{ t('news.loading_full_body') }}
                                </div>
                                <template v-else-if="hasContent(fullBodyContent ?? null)">
                                    <!-- eslint-disable vue/no-v-html -->
                                    <div
                                        v-if="!rawMode"
                                        class="prose prose-sm max-w-none dark:prose-invert"
                                        v-html="getArticleContent(fullBodyContent ?? null)"
                                    />
                                    <div
                                        v-else
                                        class="text-sm leading-relaxed whitespace-pre-wrap text-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2"
                                        v-html="getArticleContent(fullBodyContent ?? null)"
                                    />
                                    <!-- eslint-enable vue/no-v-html -->
                                </template>
                                <p v-else class="text-sm text-muted-foreground">{{ t('news.no_full_body') }}</p>
                            </template>

                            <!-- Description view (default) -->
                            <template v-else>
                                <template v-if="hasContent(readerArticle.description)">
                                    <!-- eslint-disable vue/no-v-html -->
                                    <div
                                        v-if="!rawMode"
                                        class="prose prose-sm max-w-none dark:prose-invert"
                                        v-html="getArticleContent(readerArticle.description)"
                                    />
                                    <div
                                        v-else
                                        class="text-sm leading-relaxed whitespace-pre-wrap text-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2"
                                        v-html="getArticleContent(readerArticle.description)"
                                    />
                                    <!-- eslint-enable vue/no-v-html -->
                                </template>
                                <p v-else class="text-sm text-muted-foreground">{{ t('news.no_preview') }}</p>
                            </template>
                        </div>

                        <!-- Modal footer -->
                        <div class="flex items-center justify-between gap-3 rounded-b-xl border-t border-border px-5 py-3">
                            <button
                                @click="toggleSave(readerArticle)"
                                :disabled="isSaving(readerArticle.id)"
                                class="flex cursor-pointer items-center gap-1.5 text-sm transition-colors hover:text-primary disabled:cursor-not-allowed"
                            >
                                <BookmarkCheck v-if="savedIds.has(readerArticle.id)" class="h-4 w-4 text-primary" />
                                <Bookmark v-else class="h-4 w-4" />
                                {{ savedIds.has(readerArticle.id) ? t('general.remove_saved') : t('general.read_later') }}
                            </button>
                            <a
                                :href="readerArticle.link"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="flex cursor-pointer items-center gap-1.5 text-sm text-primary hover:underline"
                            >
                                <ExternalLink class="h-4 w-4" />
                                {{ t('general.read_more') }}
                            </a>
                        </div>
                    </div>
                    <!-- end modal panel -->

                    <!-- Next arrow -->
                    <TitleTooltip :title="t('general.next')" side="left">
                        <button
                            @click.stop="goToNext"
                            :disabled="readerIndex >= articles.length - 1"
                            class="shrink-0 cursor-pointer rounded-full bg-background/90 p-2.5 shadow-lg backdrop-blur-sm transition hover:bg-background disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            <ChevronRight class="h-5 w-5" />
                        </button>
                    </TitleTooltip>
                </div>
            </div>
        </Teleport>
        <ReturnToTop />
    </AppLayout>
</template>

<style>
.article-highlight-visible {
    outline: 2px solid color-mix(in srgb, var(--primary) 78%, transparent);
    background-color: color-mix(in srgb, var(--primary) 12%, var(--card));
    box-shadow: 0 0 24px color-mix(in srgb, var(--primary) 30%, transparent);
}

.article-highlight-fading {
    outline: 2px solid transparent;
    background-color: var(--card);
    box-shadow: 0 0 0 transparent;
    transition: outline-color 5s ease-out, background-color 5s ease-out, box-shadow 5s ease-out;
}

.article-highlight-badge {
    position: absolute;
    z-index: 1;
    top: 0.5rem;
    left: 0.5rem;
    border-radius: 9999px;
    background: var(--primary);
    color: var(--primary-foreground);
    padding: 0.2rem 0.45rem;
    font-size: 0.625rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    line-height: 1;
    transition: opacity 5s ease-out;
}

.article-highlight-fading .article-highlight-badge { opacity: 0; }

@media (prefers-reduced-motion: reduce) {
    .article-highlight-fading,
    .article-highlight-badge { transition: none; }
}
</style>
