export interface WhatsAppTicketMessageParams {
  participantName: string;
  bookingReference: string;
  ticketId?: string | null;
  groupSize?: number;
  eventName?: string | null;
  eventSubtitle?: string | null;
  venueName?: string | null;
  venueCity?: string | null;
  doorsOpenTime?: string | null;
  ticketLink?: string | null;
}

/**
 * Formats a mobile number into international digits accepted by https://wa.me/<digits>.
 */
export function formatWaMeNumber(rawMobile?: string | null): string {
  let digits = String(rawMobile || '').replace(/[^0-9]/g, '');
  if (!digits) return '';

  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    digits = `91${digits}`;
  }

  return digits.length >= 10 ? digits : '';
}

/**
 * Formats a clean, warm, scannable WhatsApp greeting + ticket URL message (without image URLs).
 */
export function buildWhatsAppTicketMessage(params: WhatsAppTicketMessageParams): string {
  const name = params.participantName?.trim() || 'Guest';
  const eventTitle = params.eventName
    ? `${params.eventName}${params.eventSubtitle ? ` (${params.eventSubtitle})` : ''}`
    : 'our event';
  const venueText = [params.venueName, params.venueCity].filter(Boolean).join(', ');

  const lines = [
    `Namaste ${name},`,
    '',
    `Thank you for registering for ${eventTitle}.`,
    'We are delighted to welcome you.',
  ];

  if (venueText || params.doorsOpenTime) {
    lines.push('', 'Event Details:');
    if (venueText) lines.push(`Venue: ${venueText}`);
    if (params.doorsOpenTime) lines.push(`Timing: ${params.doorsOpenTime}`);
  }

  lines.push(
    '',
    'Your Registration:',
    `Ticket ID: ${params.ticketId || params.bookingReference}`,
    `Booking Ref: ${params.bookingReference}`,
  );

  if (params.groupSize && params.groupSize > 1) {
    lines.push(`Guests: ${params.groupSize} Members`);
  }
  if (params.ticketLink) {
    lines.push(`View Ticket: ${params.ticketLink}`);
  }

  lines.push(
    '',
    'Your official event ticket image is attached here.',
    'See you at the venue.',
  );

  return lines.join('\n');
}

export function buildWhatsAppShareUrl(mobile: string | null | undefined, message: string): string | null {
  const digits = formatWaMeNumber(mobile);
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
