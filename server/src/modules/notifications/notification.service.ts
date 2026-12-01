import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { NotificationLogModel } from './notification.model.js';
import { BookingModel, type IBooking } from '../bookings/booking.model.js';
import { TicketModel } from '../tickets/ticket.model.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { NotFoundError } from '../../utils/errors.js';

/**
 * Formats a participant mobile number into international digit format expected by https://wa.me/<digits>.
 */
export function formatWaMeNumber(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, '');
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

export function buildManualWhatsAppMessage(params: {
  participantName: string;
  bookingReference: string;
  ticketId?: string | null;
  groupSize?: number;
  eventName: string;
  eventSubtitle?: string;
  venueName?: string;
  venueCity?: string;
  ticketLink?: string | null;
  imageUrl?: string | null;
}): string {
  const venueText = [params.venueName, params.venueCity].filter(Boolean).join(', ');
  const lines = [
    `Hello ${params.participantName},`,
    '',
    `Event: ${params.eventName}${params.eventSubtitle ? ` (${params.eventSubtitle})` : ''}${venueText ? ` — ${venueText}` : ''}`,
    `Registration ID: ${params.ticketId || params.bookingReference}`,
    `Booking Reference: ${params.bookingReference}${params.groupSize && params.groupSize > 1 ? ` (${params.groupSize} Members)` : ''}`,
  ];

  if (params.ticketLink) {
    lines.push(`Ticket Link: ${params.ticketLink}`);
  }
  if (params.imageUrl) {
    lines.push(`Ticket Image URL: ${params.imageUrl}`);
  }

  lines.push('');
  lines.push('Please find your official event image pass attached.');

  return lines.join('\n');
}

export function buildWaMeUrl(mobile: string, message: string): string | null {
  const digits = formatWaMeNumber(mobile);
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export async function updateManualWhatsAppShareStatus(params: {
  bookingId: string;
  sent: boolean;
  adminUserId: string;
  note?: string;
}): Promise<{ booking: IBooking }> {
  const booking = await BookingModel.findById(params.bookingId);
  if (!booking) throw new NotFoundError('Booking not found');

  booking.whatsappShareStatus = params.sent ? 'SENT' : 'NOT_SENT';
  booking.whatsappSharedAt = params.sent ? new Date() : undefined;
  booking.whatsappSharedBy = params.sent ? new mongoose.Types.ObjectId(params.adminUserId) : undefined;
  await booking.save();

  if (params.sent) {
    const [ticket, event] = await Promise.all([
      TicketModel.findOne({ bookingId: booking._id, status: { $ne: 'REISSUED' } })
        .sort({ createdAt: -1 })
        .lean(),
      getOrCreateEventConfig(),
    ]);

    const frontendBase = env.FRONTEND_URL.replace(/\/+$/, '');
    const ticketLink = ticket ? `${frontendBase}/ticket/${ticket.secureReference}` : null;
    const imageUrl = ticket
      ? `${frontendBase}/api/v1/tickets/pass/${ticket.secureReference}/download?format=png`
      : null;

    const preview = buildManualWhatsAppMessage({
      participantName: booking.primaryContact.fullName,
      bookingReference: booking.bookingReference,
      ticketId: ticket?.ticketId,
      groupSize: ticket?.groupSize ?? booking.totalTickets,
      eventName: event.name,
      eventSubtitle: event.subtitle,
      venueName: event.venue.name,
      venueCity: event.venue.city,
      ticketLink,
      imageUrl,
    });

    await NotificationLogModel.create({
      bookingId: booking._id,
      bookingReference: booking.bookingReference,
      ticketId: ticket?.ticketId,
      channel: 'WHATSAPP',
      templateType: 'TICKET_DELIVERY',
      recipient: booking.primaryContact.mobile,
      subject: params.note
        ? `Manual WhatsApp Share — ${params.note}`
        : `Manual WhatsApp Ticket Shared — ${booking.bookingReference}`,
      messagePreview: preview.slice(0, 1000),
      status: 'SENT',
      providerMode: 'manual_wa_me',
      attempts: 1,
      maxAttempts: 1,
      sentAt: booking.whatsappSharedAt,
    });
  }

  return { booking: booking.toObject() as unknown as IBooking };
}

export interface ManualShareOverviewResult {
  items: Array<Record<string, unknown>>;
  total: number;
  summary: {
    totalPaid: number;
    sentCount: number;
    notSentCount: number;
  };
}

export async function getManualShareQueueOverview(params: {
  status?: 'NOT_SENT' | 'SENT';
  search?: string;
  skip: number;
  limit: number;
}): Promise<ManualShareOverviewResult> {
  const baseFilter: Record<string, unknown> = { status: 'PAID' };
  const filter: Record<string, unknown> = { ...baseFilter };

  if (params.status === 'SENT') {
    filter.whatsappShareStatus = 'SENT';
  } else if (params.status === 'NOT_SENT') {
    filter.whatsappShareStatus = { $ne: 'SENT' };
  }

  if (params.search?.trim()) {
    const q = params.search.trim();
    const matchingTickets = await TicketModel.find({ ticketId: new RegExp(q, 'i') })
      .select('bookingId')
      .lean();
    const bookingIds = matchingTickets.map((t) => t.bookingId);
    filter.$or = [
      { bookingReference: new RegExp(q, 'i') },
      { 'primaryContact.fullName': new RegExp(q, 'i') },
      { 'primaryContact.mobile': new RegExp(q, 'i') },
      ...(bookingIds.length > 0 ? [{ _id: { $in: bookingIds } }] : []),
    ];
  }

  const [bookings, total, totalPaid, sentCount, event] = await Promise.all([
    BookingModel.find(filter).sort({ createdAt: -1 }).skip(params.skip).limit(params.limit).lean(),
    BookingModel.countDocuments(filter),
    BookingModel.countDocuments(baseFilter),
    BookingModel.countDocuments({ ...baseFilter, whatsappShareStatus: 'SENT' }),
    getOrCreateEventConfig(),
  ]);

  const bookingIds = bookings.map((b) => b._id);
  const tickets = await TicketModel.find({
    bookingId: { $in: bookingIds },
    status: { $ne: 'REISSUED' },
  })
    .sort({ createdAt: -1 })
    .lean();

  const ticketByBooking = new Map<string, (typeof tickets)[number]>();
  for (const t of tickets) {
    const key = String(t.bookingId);
    if (!ticketByBooking.has(key)) ticketByBooking.set(key, t);
  }

  const frontendBase = env.FRONTEND_URL.replace(/\/+$/, '');
  const items = bookings.map((b) => {
    const ticket = ticketByBooking.get(String(b._id)) ?? null;
    const ticketLink = ticket ? `${frontendBase}/ticket/${ticket.secureReference}` : null;
    const imageUrl = ticket
      ? `${frontendBase}/api/v1/tickets/pass/${ticket.secureReference}/download?format=png`
      : null;
    const shareMessage = buildManualWhatsAppMessage({
      participantName: b.primaryContact.fullName,
      bookingReference: b.bookingReference,
      ticketId: ticket?.ticketId,
      groupSize: ticket?.groupSize ?? b.totalTickets,
      eventName: event.name,
      eventSubtitle: event.subtitle,
      venueName: event.venue.name,
      venueCity: event.venue.city,
      ticketLink,
      imageUrl,
    });

    return {
      ...b,
      whatsappShareStatus: b.whatsappShareStatus ?? 'NOT_SENT',
      ticket,
      shareMessage,
      waMeUrl: buildWaMeUrl(b.primaryContact.mobile, shareMessage),
      ticketLink,
      imageUrl,
    };
  });

  return {
    items,
    total,
    summary: {
      totalPaid,
      sentCount,
      notSentCount: Math.max(0, totalPaid - sentCount),
    },
  };
}

export async function sendOtpNotification(params: { mobile: string; otp: string }): Promise<void> {
  logger.info(
    { mobile: params.mobile },
    '[MANUAL MODE] Verification OTP issued (automatic WhatsApp dispatch is disabled)',
  );

  await NotificationLogModel.create({
    channel: 'WHATSAPP',
    templateType: 'OTP',
    recipient: params.mobile,
    messagePreview: `Verification OTP generated (valid ${env.OTP_EXPIRES_MINUTES} min)`,
    status: 'SENT',
    providerMode: 'manual',
    attempts: 1,
    maxAttempts: 1,
    sentAt: new Date(),
  });
}
