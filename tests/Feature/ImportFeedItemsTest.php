<?php

declare(strict_types=1);

use App\Models\Feed;
use App\Models\News;
use App\Models\User;
use App\Models\Setting;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;
use App\Domains\News\Jobs\EnrichArticleJob;
use App\Domains\Feed\Jobs\ImportFeedItemsJob;
use App\Domains\News\Jobs\WithoutOverlappingPublisherWork;

$rssXml = <<<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test Feed</title>
    <link>https://example.com</link>
    <item>
      <title>Test Article</title>
      <link>https://example.com/article-1</link>
      <guid>https://example.com/article-1</guid>
      <description>A test description</description>
      <pubDate>Mon, 09 Mar 2026 10:00:00 +0000</pubDate>
    </item>
  </channel>
</rss>
XML;

describe('ImportFeedItemsJob', function () use ($rssXml) {
    beforeEach(function () {
        Queue::fake();
        User::factory()->create(['is_admin' => true]);
        $this->actingAs(User::first());
    });

    it('creates a new News record for a new item', function () use ($rssXml) {
        $feed = Feed::factory()->create();

        (new ImportFeedItemsJob($feed->id, $rssXml))->handle();

        expect(News::query()->where('feed_id', $feed->id)->count())->toBe(1);
        $this->assertDatabaseHas('news', [
            'feed_id' => $feed->id,
            'title' => 'Test Article',
            'link' => 'https://example.com/article-1',
        ]);
    });

    it('stores the original RSS publication instant independently of ingestion timestamps', function () {
        $feed = Feed::factory()->create();
        $xml = '<rss version="2.0"><channel><title>x</title><item><title>Timed</title><link>https://example.com/timed</link><guid>timed</guid><pubDate>Mon, 09 Mar 2026 10:00:00 +0000</pubDate></item></channel></rss>';
        (new ImportFeedItemsJob($feed->id, $xml))->handle();
        $article = News::query()->where('feed_id', $feed->id)->firstOrFail();
        $article->created_at = now();
        $article->save();
        expect($article->fresh()->published_at->toIso8601String())->toBe('2026-03-09T10:00:00+00:00')
            ->and($article->fresh()->created_at->toIso8601String())->not->toBe($article->fresh()->published_at->toIso8601String());
    });

    it('stores null publication time for missing or invalid RSS pubDate', function () {
        $feed = Feed::factory()->create();
        foreach ([null, 'not a valid date'] as $index => $pubDate) {
            $date = $pubDate === null ? '' : '<pubDate>'.$pubDate.'</pubDate>';
            $xml = '<rss version="2.0"><channel><title>x</title><item><title>Item '.$index.'</title><link>https://example.com/item-'.$index.'</link><guid>item-'.$index.'</guid>'.$date.'</item></channel></rss>';
            (new ImportFeedItemsJob($feed->id, $xml))->handle();
            expect(News::query()->where('guid', 'item-'.$index)->firstOrFail()->published_at)->toBeNull();
        }
    });

    it('does not use Atom updated as a publication date', function () {
        $feed = Feed::factory()->create();
        $xml = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry><title>Updated only</title><id>urn:updated-only</id><link href="https://example.com/updated-only"/><updated>2026-03-09T10:00:00Z</updated></entry></feed>';
        (new ImportFeedItemsJob($feed->id, $xml))->handle();
        expect(News::query()->where('guid', 'urn:updated-only')->firstOrFail()->published_at)->toBeNull();
    });

    it('prefers Atom published over a different updated instant', function () {
        $feed = Feed::factory()->create();
        $xml = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry><title>Published</title><id>urn:published</id><link href="https://example.com/published"/><published>2026-03-09T10:00:00Z</published><updated>2026-03-10T12:00:00Z</updated></entry></feed>';
        (new ImportFeedItemsJob($feed->id, $xml))->handle();
        expect(News::query()->where('guid', 'urn:published')->firstOrFail()->published_at->toIso8601String())->toBe('2026-03-09T10:00:00+00:00');
    });

    it('does not create a duplicate for an already-imported item', function () use ($rssXml) {
        $feed = Feed::factory()->create();
        News::factory()->create([
            'feed_id' => $feed->id,
            'guid' => 'https://example.com/article-1',
            'link' => 'https://example.com/article-1',
        ]);

        (new ImportFeedItemsJob($feed->id, $rssXml))->handle();

        expect(News::query()->where('feed_id', $feed->id)->count())->toBe(1);
    });

    it('dispatches one unified enrichment job for an article without an image', function () use ($rssXml) {
        $feed = Feed::factory()->create();

        (new ImportFeedItemsJob($feed->id, $rssXml))->handle();

        Queue::assertPushed(EnrichArticleJob::class, 1);
    });

    it('still enriches a missing thumbnail when body scraping is disabled for the feed', function () use ($rssXml) {
        Setting::set('scrape_full_body', 'true');
        $feed = Feed::factory()->create(['disable_full_article_scraping' => true]);

        (new ImportFeedItemsJob($feed->id, $rssXml))->handle();

        Queue::assertPushed(EnrichArticleJob::class, 1);
    });

    it('dispatches one enrichment job when body scraping enabled and feed override is off', function () use ($rssXml) {
        Setting::set('scrape_full_body', 'true');
        $feed = Feed::factory()->create(['disable_full_article_scraping' => false]);

        (new ImportFeedItemsJob($feed->id, $rssXml))->handle();

        Queue::assertPushed(EnrichArticleJob::class, 1);
    });

    it('keeps an RSS media thumbnail and avoids image-only enrichment', function () {
        $feed = Feed::factory()->create();
        $xml = '<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>x</title><item><title>A</title><link>https://example.com/a</link><guid>a</guid><media:thumbnail url="https://example.com/rss.jpg" /></item></channel></rss>';

        (new ImportFeedItemsJob($feed->id, $xml))->handle();

        expect(News::query()->where('feed_id', $feed->id)->first()->thumbnail_url)->toBe('https://example.com/rss.jpg');
        Queue::assertNotPushed(EnrichArticleJob::class);
    });

    it('rejects non-http image links supplied by RSS metadata', function () {
        $feed = Feed::factory()->create();
        $xml = '<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>x</title><item><title>A</title><link>https://example.com/a</link><guid>a</guid><media:thumbnail url="javascript:alert(1)" /></item></channel></rss>';

        (new ImportFeedItemsJob($feed->id, $xml))->handle();

        expect(News::query()->where('feed_id', $feed->id)->first()->thumbnail_url)->toBeNull();
        Queue::assertPushed(EnrichArticleJob::class, 1);
    });

    it('releases duplicate feed imports while the same feed import lock is held', function () {
        config(['feedarium.publisher_throttle.cache_store' => 'array']);
        $feed = Feed::factory()->create();
        $lock = Cache::store('array')->lock('feedarium:work:import:feed:'.$feed->id, 180);
        expect($lock->get())->toBeTrue();
        $deferredJob = new class($feed->id)
        {
            public int $releasedFor = 0;

            public function __construct(public int $feedId) {}

            public function publisherWorkKey(): string
            {
                return 'import:feed:'.$this->feedId;
            }

            public function publisherWorkLockExpiresAfter(): int
            {
                return 180;
            }

            public function release(int $delay): void
            {
                $this->releasedFor = $delay;
            }
        };
        $ran = false;

        app(WithoutOverlappingPublisherWork::class)->handle($deferredJob, function () use (&$ran): void {
            $ran = true;
        });
        $lock->release();

        expect($deferredJob->releasedFor)->toBe(5)->and($ran)->toBeFalse();
    });
});
