<?php

namespace App\Models;

use Illuminate\Support\Carbon;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Factories\HasFactory;

/**
 * @property int $id
 * @property string $name
 * @property string $url
 * @property string|null $description
 * @property bool $active
 * @property int|null $category_id
 * @property string|null $feed_type
 * @property string|null $language
 * @property string|null $site_url
 * @property string|null $favicon_url
 * @property string|null $etag
 * @property string|null $last_modified_header
 * @property Carbon|null $last_fetched_at
 * @property string|null $hub_url
 * @property bool $disable_full_article_scraping
 * @property bool $hide_image_in_detail
 * @property string|null $websub_secret
 * @property Carbon|null $websub_subscribed_at
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 * @property-read Category|null $category
 * @property-read Collection<int, News> $news
 */
final class Feed extends Model
{
    use HasFactory;

    protected $fillable = [
        'name',
        'url',
        'description',
        'active',
        'category_id',
        'feed_type',
        'language',
        'site_url',
        'favicon_url',
        'etag',
        'last_modified_header',
        'last_fetched_at',
        'hub_url',
        'disable_full_article_scraping',
        'hide_image_in_detail',
        'websub_secret',
        'websub_subscribed_at',
    ];

    /** @var list<string> */
    protected $hidden = [
        'websub_secret',
    ];

    protected function casts(): array
    {
        return [
            'active' => 'boolean',
            'disable_full_article_scraping' => 'boolean',
            'hide_image_in_detail' => 'boolean',
            'last_fetched_at' => 'datetime',
            'websub_subscribed_at' => 'datetime',
        ];
    }

    public function category(): BelongsTo
    {
        return $this->belongsTo(Category::class);
    }

    public function news(): HasMany
    {
        return $this->hasMany(News::class);
    }
}
