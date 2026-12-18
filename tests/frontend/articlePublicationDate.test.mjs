import assert from 'node:assert/strict';
import test from 'node:test';
import {
    formatPublicationGroupLabel,
    formatPublicationTimestamp,
    isPublicationToday,
    publicationDayKey,
} from '../../resources/js/composables/articlePublicationDate.ts';

test('formats today as time and older publication dates in English and Turkish', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    assert.equal(
        formatPublicationTimestamp('2026-12-17T14:35:00Z', { locale: 'en', timeZone: 'Europe/London', missingLabel: 'Unknown', now }),
        '14:35',
    );
    assert.equal(
        formatPublicationTimestamp('2026-12-16T14:35:00Z', { locale: 'en', timeZone: 'Europe/London', missingLabel: 'Unknown', now }),
        '16 Dec 2026, 14:35',
    );
    assert.equal(
        formatPublicationTimestamp('2026-12-17T14:35:00Z', { locale: 'tr', timeZone: 'Europe/Istanbul', missingLabel: 'Bilinmiyor', now }),
        '17:35',
    );
    assert.equal(
        formatPublicationTimestamp('2026-12-16T14:35:00Z', { locale: 'tr', timeZone: 'Europe/Istanbul', missingLabel: 'Bilinmiyor', now }),
        '16 Ara 2026, 17:35',
    );
});

test('classifies and formats by local calendar day across timezone boundaries', () => {
    const now = new Date('2026-12-17T23:30:00Z');
    const value = '2026-12-18T00:30:00Z';
    assert.equal(isPublicationToday(value, 'Europe/Istanbul', now), true);
    assert.equal(publicationDayKey(value, 'Europe/Istanbul'), publicationDayKey(now.toISOString(), 'Europe/Istanbul'));
    assert.equal(formatPublicationTimestamp(value, { locale: 'en', timeZone: 'Europe/Istanbul', missingLabel: 'Unknown', now }), '03:30');
});

test('formats grouping labels from local calendar keys without UTC offset shifting', () => {
    const key = publicationDayKey('2026-12-18T02:00:00Z', 'America/Los_Angeles');
    assert.equal(key, '2026-12-17');
    assert.equal(
        formatPublicationGroupLabel(key, '2026-12-18', '2026-12-16', 'en', { today: 'Today', yesterday: 'Yesterday', unknown: 'Unknown date' }),
        'Thursday, 17 December 2026',
    );
    assert.equal(
        formatPublicationGroupLabel(key, '2026-12-17', '2026-12-16', 'tr', { today: 'Bugün', yesterday: 'Dün', unknown: 'Bilinmiyor' }),
        'Bugün',
    );
});

test('handles daylight-saving transitions using the publication instant', () => {
    const before = '2026-03-29T00:30:00Z';
    const after = '2026-03-29T01:30:00Z';
    assert.equal(
        formatPublicationTimestamp(before, {
            locale: 'en',
            timeZone: 'Europe/London',
            missingLabel: 'Unknown',
            now: new Date('2026-03-29T02:00:00Z'),
        }),
        '00:30',
    );
    assert.equal(
        formatPublicationTimestamp(after, {
            locale: 'en',
            timeZone: 'Europe/London',
            missingLabel: 'Unknown',
            now: new Date('2026-03-29T02:00:00Z'),
        }),
        '02:30',
    );
});

test('uses explicit fallback for missing/invalid publication timestamps and invalid timezones', () => {
    const options = { locale: 'en', timeZone: 'not-a-timezone', missingLabel: 'Publication date unavailable', now: new Date('2026-12-17T12:00:00Z') };
    assert.equal(formatPublicationTimestamp(null, options), 'Publication date unavailable');
    assert.equal(formatPublicationTimestamp('invalid date', options), 'Publication date unavailable');
    assert.equal(formatPublicationTimestamp('2026-12-17T14:35:00Z', options), '14:35');
});
