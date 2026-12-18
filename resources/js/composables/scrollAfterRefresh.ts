/** Runs the complete manual refresh pipeline and scrolls only after display and acknowledgement succeed. */
export function scrollDocumentToTop(
    scrollTo: (options: ScrollToOptions) => void,
    prefersReducedMotion: () => boolean,
): void {
    scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
}

export function shouldShowReturnToTop(scrollY: number, threshold = 400): boolean {
    return scrollY > threshold;
}

export async function refreshAndScroll<T>(options: {
    capture: () => Promise<number | null>;
    load: (snapshotId: number) => Promise<T | null>;
    acknowledge: (snapshotId: number, displayed: T) => Promise<boolean>;
    isCurrent: () => boolean;
    scrollTo: (options: ScrollToOptions) => void;
    prefersReducedMotion: () => boolean;
}): Promise<{ snapshotId: number; displayed: T } | null> {
    const snapshotId = await options.capture();
    if (snapshotId === null || !options.isCurrent()) return null;
    const displayed = await options.load(snapshotId);
    if (displayed === null || !options.isCurrent()) return null;
    if (!(await options.acknowledge(snapshotId, displayed)) || !options.isCurrent()) return null;

    scrollDocumentToTop(options.scrollTo, options.prefersReducedMotion);

    return { snapshotId, displayed };
}
