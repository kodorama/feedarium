<script setup lang="ts">
import { scrollDocumentToTop, shouldShowReturnToTop } from '@/composables/scrollAfterRefresh';
import { ArrowUp } from 'lucide-vue-next';
import { onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const visible = ref(false);
const updateVisibility = () => { visible.value = shouldShowReturnToTop(window.scrollY); };
const scrollToTop = () => scrollDocumentToTop((options) => window.scrollTo(options), () => window.matchMedia('(prefers-reduced-motion: reduce)').matches);

onMounted(() => {
    updateVisibility();
    window.addEventListener('scroll', updateVisibility, { passive: true });
});
onUnmounted(() => window.removeEventListener('scroll', updateVisibility));
</script>

<template>
    <Transition name="return-to-top">
        <button
            v-if="visible"
            type="button"
            :aria-label="t('general.back_to_top')"
            class="fixed bottom-5 right-4 z-20 inline-flex size-11 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-lg transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:bottom-6 sm:right-6"
            @click="scrollToTop"
        >
            <ArrowUp class="size-5" aria-hidden="true" />
        </button>
    </Transition>
</template>

<style scoped>
.return-to-top-enter-active, .return-to-top-leave-active { transition: opacity 150ms ease, transform 150ms ease; }
.return-to-top-enter-from, .return-to-top-leave-to { opacity: 0; transform: translateY(0.5rem); }
@media (prefers-reduced-motion: reduce) {
    .return-to-top-enter-active, .return-to-top-leave-active { transition: none; }
}
</style>
