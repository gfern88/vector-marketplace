export type EventProvider = 'google' | 'microsoft';
export type EventAction = 'create' | 'update' | 'cancel';
export type ProviderEvent = {
  id: string;
  remoteId?: string;
  start: string;
  end: string;
  location: string;
  reminderMinutes: number;
};

function valid(event: ProviderEvent): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.id))
    throw new Error('Invalid event id');
  for (const value of [event.start, event.end]) {
    if (!/(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
      throw new Error('Invalid event time');
  }
  if (Date.parse(event.end) <= Date.parse(event.start)) throw new Error('Invalid event interval');
  if (typeof event.location !== 'string' || !event.location.trim() || event.location.length > 500)
    throw new Error('Invalid event location');
  if (!Number.isInteger(event.reminderMinutes) || event.reminderMinutes < 0 || event.reminderMinutes > 40320)
    throw new Error('Invalid reminder');
}

async function request(
  url: string,
  access: string,
  method: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error('Calendar event operation failed');
  if (response.status === 204 || method === 'DELETE') return {};
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new Error('Invalid calendar event response');
  return result as Record<string, unknown>;
}

export async function writeEvent(
  provider: EventProvider,
  access: string,
  action: EventAction,
  event: ProviderEvent,
): Promise<string> {
  if (!access || access.length > 8192) throw new Error('Invalid calendar access');
  if (!['google', 'microsoft'].includes(provider) || !['create', 'update', 'cancel'].includes(action))
    throw new Error('Invalid event operation');
  valid(event);
  if (
    action !== 'create' &&
    (!event.remoteId || event.remoteId.length > 512 || /[\r\n]/.test(event.remoteId))
  )
    throw new Error('Missing provider event id');
  if (provider === 'google') {
    const id = event.id.replaceAll('-', '').toLowerCase();
    const body = {
      ...(action === 'create' ? { id } : {}),
      summary: 'Marketplace pickup',
      location: event.location,
      start: { dateTime: event.start },
      end: { dateTime: event.end },
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: event.reminderMinutes }] },
      extendedProperties: { private: { marketplaceBookingId: event.id } },
    };
    if (action === 'cancel') {
      await request(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(event.remoteId!)}`,
        access,
        'DELETE',
      );
      return event.id;
    }
    if (action === 'update') {
      await request(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(event.remoteId!)}`,
        access,
        'PATCH',
        body,
      );
      return event.remoteId!;
    }
    const result = await request(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events`,
      access,
      'POST',
      body,
    );
    if (typeof result.id !== 'string' || result.id !== id) throw new Error('Invalid created calendar event');
    return result.id;
  }
  const body = {
    subject: 'Marketplace pickup',
    location: { displayName: event.location },
    start: { dateTime: event.start, timeZone: 'UTC' },
    end: { dateTime: event.end, timeZone: 'UTC' },
    isReminderOn: true,
    reminderMinutesBeforeStart: event.reminderMinutes,
    ...(action === 'create' ? { transactionId: event.id } : {}),
    singleValueExtendedProperties: [
      { id: 'String {00020329-0000-0000-C000-000000000046} Name MarketplaceBookingId', value: event.id },
    ],
  };
  if (action === 'cancel') {
    await request(
      `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(event.remoteId!)}`,
      access,
      'DELETE',
    );
    return event.id;
  }
  if (action === 'update') {
    await request(
      `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(event.remoteId!)}`,
      access,
      'PATCH',
      body,
    );
    return event.remoteId!;
  }
  const result = await request('https://graph.microsoft.com/v1.0/me/events', access, 'POST', body);
  if (typeof result.id !== 'string' || !result.id) throw new Error('Invalid created calendar event');
  return result.id;
}
