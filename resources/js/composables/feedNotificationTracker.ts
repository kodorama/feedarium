export interface FeedUpdateFilters {
    feed_id?: number;
    category_id?: number;
    unread_only?: number;
}

export interface FeedUpdateResponse {
    count: number;
    latest_id: number;
    unread_counts?: Record<number, number>;
}

export type FeedUpdateRequest = (params: Record<string, unknown>, method: 'GET' | 'POST') => Promise<FeedUpdateResponse>;

export async function loadAtSnapshot(
    capture: () => Promise<number | null>,
    load: (snapshotId: number) => Promise<boolean>,
    isCurrent: () => boolean = () => true,
): Promise<number | null> {
    const snapshotId = await capture();
    if (snapshotId === null || !isCurrent() || !(await load(snapshotId))) return null;

    return snapshotId;
}

/** Tracks the imported high-water mark separately from articles displayed and acknowledged. */
export class FeedNotificationTracker {
    private importedId: number | null = null;
    private acknowledgedId: number | null = null;
    private displayedIds = new Set<number>();
    private activeFilters = '';
    private generation = 0;
    private revision = 0;
    private checking = false;
    private inFlightRequest: Promise<FeedUpdateResponse> | null = null;
    private inFlightKind: 'poll' | 'acknowledgement' | null = null;
    private markAllReconciliation: Promise<void> | null = null;
    private markAllRevision = 0;
    private initialized = false;
    private count = 0;
    private readonly request: FeedUpdateRequest;

    constructor(request: FeedUpdateRequest) {
        this.request = request;
    }

    getState() {
        return {
            count: this.count,
            importedId: this.importedId,
            acknowledgedId: this.acknowledgedId,
            displayedIds: [...this.displayedIds],
            initialized: this.initialized,
        };
    }

    beginContext(): number {
        this.generation++;
        this.revision++;

        return this.generation;
    }

    initializeContext(filters: FeedUpdateFilters, snapshotId: number, generation: number): boolean {
        if (generation !== this.generation) return false;

        this.activeFilters = JSON.stringify(filters);
        this.importedId = snapshotId;
        this.acknowledgedId = snapshotId;
        this.displayedIds.clear();
        this.count = 0;
        this.initialized = true;
        this.revision++;

        return true;
    }

    async captureSnapshot(filters: FeedUpdateFilters): Promise<number | null> {
        try {
            const response = await this.request({ ...filters }, 'GET');

            return response.latest_id;
        } catch {
            return null;
        }
    }

    async checkForUpdates(filters: FeedUpdateFilters): Promise<boolean> {
        if (this.checking || !this.initialized || this.activeFilters !== JSON.stringify(filters) || this.acknowledgedId === null) return false;

        this.checking = true;
        const generation = this.generation;
        const revision = this.revision;
        const acknowledgedId = this.acknowledgedId;

        try {
            const request = this.request(
                {
                    ...filters,
                    after_id: acknowledgedId,
                    exclude_ids: [...this.displayedIds],
                },
                'POST',
            );
            this.inFlightRequest = request;
            this.inFlightKind = 'poll';
            const response = await request;
            // Poll responses always report the global latest article ID. Keep
            // that monotonic high-water knowledge even when their count is
            // stale, so a refresh can recount rows beyond its list snapshot.
            this.importedId = Math.max(this.importedId ?? 0, response.latest_id);
            if (generation !== this.generation || revision !== this.revision) return false;

            this.count = response.count;
            // In unread-only mode, read mutations can make existing arrivals
            // disappear from this filtered count. That is not a display ack.
            if (this.count === 0 && filters.unread_only !== 1) this.acknowledgeThrough(response.latest_id);
            return true;
        } catch {
            // Keep the previous imported watermark and count; a later poll retries.
            return false;
        } finally {
            this.checking = false;
            this.inFlightRequest = null;
            this.inFlightKind = null;
        }
    }

    /** A successful manual refresh acknowledges every imported ID through its captured snapshot. */
    async acknowledgeSnapshot(snapshotId: number, filters: FeedUpdateFilters, generation: number): Promise<boolean> {
        if (
            generation !== this.generation ||
            !this.initialized ||
            this.activeFilters !== JSON.stringify(filters) ||
            this.acknowledgedId === null ||
            snapshotId < this.acknowledgedId
        )
            return false;

        this.revision++;
        while (this.checking) {
            const request = this.inFlightRequest;
            if (request === null) return false;
            try {
                await request;
            } catch {
                // A failed poll must not block a fresh snapshot acknowledgement.
            }
            if (generation !== this.generation) return false;
        }

        this.checking = true;
        const revision = this.revision;
        try {
            // Count only imports newer than the successful list boundary. Rows
            // within the snapshot are acknowledged even when publication-time
            // sorting leaves them on later pages.
            const request = this.request({ ...filters, after_id: snapshotId, exclude_ids: [] }, 'POST');
            this.inFlightRequest = request;
            this.inFlightKind = 'acknowledgement';
            const response = await request;
            if (generation !== this.generation || revision !== this.revision) return false;

            this.importedId = Math.max(this.importedId ?? 0, response.latest_id, snapshotId);
            this.acknowledgedId = Math.max(this.acknowledgedId, snapshotId);
            this.displayedIds = new Set([...this.displayedIds].filter((id) => id > snapshotId));
            this.count = response.count;
            this.revision++;

            return true;
        } catch {
            // Preserve the previous watermark/count so Refresh can safely retry.
            return false;
        } finally {
            this.checking = false;
            this.inFlightRequest = null;
            this.inFlightKind = null;
        }
    }

    async acknowledgeDisplayed(snapshotId: number, filters: FeedUpdateFilters, displayedIds: number[], generation: number): Promise<boolean> {
        if (
            generation !== this.generation ||
            !this.initialized ||
            this.activeFilters !== JSON.stringify(filters) ||
            this.acknowledgedId === null ||
            snapshotId <= this.acknowledgedId
        )
            return false;

        for (const id of displayedIds) {
            if (id > this.acknowledgedId && id <= snapshotId) this.displayedIds.add(id);
        }
        this.revision++;

        // A poll or an earlier acknowledgement may already be using the shared
        // request slot. Wait for it, then reconcile this newest displayed set.
        while (this.checking) {
            const inFlightRequest = this.inFlightRequest;
            if (inFlightRequest === null) return false;
            try {
                await inFlightRequest;
            } catch {
                // A failed poll must not discard this display acknowledgement.
            }
            if (generation !== this.generation) return false;
        }

        this.checking = true;
        const revision = this.revision;
        const acknowledgedId = this.acknowledgedId;

        try {
            const request = this.request(
                {
                    ...filters,
                    after_id: acknowledgedId,
                    through_id: snapshotId,
                    exclude_ids: [...this.displayedIds],
                },
                'POST',
            );
            this.inFlightRequest = request;
            this.inFlightKind = 'acknowledgement';
            const response = await request;
            if (generation !== this.generation || revision !== this.revision) return false;

            let pendingCount = response.count;
            const latestId = Math.max(this.importedId ?? 0, response.latest_id);
            if (latestId > snapshotId) {
                const remainingRequest = this.request(
                    {
                        ...filters,
                        after_id: snapshotId,
                        exclude_ids: [...this.displayedIds].filter((id) => id > snapshotId),
                    },
                    'POST',
                );
                this.inFlightRequest = remainingRequest;
                this.inFlightKind = 'acknowledgement';
                const remaining = await remainingRequest;
                if (generation !== this.generation || revision !== this.revision) return false;

                pendingCount += remaining.count;
                this.importedId = Math.max(latestId, remaining.latest_id);
            } else {
                this.importedId = latestId;
            }

            if (response.count === 0) {
                this.acknowledgeThrough(snapshotId);
                this.count = pendingCount;
            } else {
                this.count = pendingCount;
            }

            return true;
        } catch {
            return false;
        } finally {
            this.checking = false;
            this.inFlightRequest = null;
            this.inFlightKind = null;
        }
    }

    /** Recount after Mark All without changing the displayed-article watermark. */
    async reconcileAfterMarkAll(filters: FeedUpdateFilters): Promise<void> {
        this.markAllRevision++;
        // Invalidate only an old poll. A refresh acknowledgement must complete
        // its snapshot transaction, then this method performs a fresh recount.
        if (this.inFlightKind === 'poll') this.revision++;
        if (this.markAllReconciliation) return this.markAllReconciliation;
        const generation = this.generation;
        this.markAllReconciliation = (async () => {
            let reconciledRevision = 0;
            while (
                generation === this.generation &&
                this.initialized &&
                this.activeFilters === JSON.stringify(filters) &&
                reconciledRevision < this.markAllRevision
            ) {
                const requestedRevision = this.markAllRevision;
                while (this.checking) {
                    const request = this.inFlightRequest;
                    if (request === null) break;
                    try {
                        await request;
                    } catch {
                        // Recount below from current server state.
                    }
                    if (generation !== this.generation) return;
                }
                if (generation !== this.generation || !this.initialized || this.activeFilters !== JSON.stringify(filters)) return;
                const succeeded = await this.checkForUpdates(filters);
                // A failed request is recoverable by the next scheduled poll;
                // do not spin. If another mutation happened in flight, its
                // newer revision still requires one authoritative recount.
                if (succeeded || this.markAllRevision === requestedRevision) reconciledRevision = requestedRevision;
            }
        })().finally(() => {
            this.markAllReconciliation = null;
        });
        return this.markAllReconciliation;
    }

    private acknowledgeThrough(id: number): void {
        this.acknowledgedId = Math.max(this.acknowledgedId ?? 0, id);
        this.displayedIds = new Set([...this.displayedIds].filter((displayedId) => displayedId > id));
        this.count = 0;
        this.revision++;
    }
}
