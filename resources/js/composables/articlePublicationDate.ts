export interface PublicationDateOptions {
    locale: string;
    timeZone: string;
    missingLabel: string;
    now?: Date;
}

function formatter(locale: string, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    try {
        return new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
        return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
    }
}

export function publicationDayKey(value: string | null, timeZone: string): string | null {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return formatter('en-CA', timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function isPublicationToday(value: string | null, timeZone: string, now: Date = new Date()): boolean {
    return (
        value !== null &&
        publicationDayKey(value, timeZone) !== null &&
        publicationDayKey(value, timeZone) === publicationDayKey(now.toISOString(), timeZone)
    );
}

export function formatPublicationDayKey(key: string, locale: string): string {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!match) return '';
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
    return new Intl.DateTimeFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
    }).format(date);
}

export function formatPublicationGroupLabel(
    key: string,
    todayKey: string,
    yesterdayKey: string,
    locale: string,
    labels: { today: string; yesterday: string; unknown: string },
): string {
    if (key === '__unknown__') return labels.unknown;
    if (key === todayKey) return labels.today;
    if (key === yesterdayKey) return labels.yesterday;
    return formatPublicationDayKey(key, locale);
}

export function formatPublicationTimestamp(value: string | null, options: PublicationDateOptions): string {
    if (!value) return options.missingLabel;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return options.missingLabel;
    const locale = options.locale === 'tr' ? 'tr-TR' : 'en-GB';
    const timeZone = options.timeZone;
    const timeOptions: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    if (isPublicationToday(value, timeZone, options.now)) {
        return formatter(locale, timeZone, timeOptions).format(date);
    }
    return `${formatter(locale, timeZone, { day: '2-digit', month: 'short', year: 'numeric' }).format(date)}, ${formatter(locale, timeZone, timeOptions).format(date)}`;
}
