import mongoose from 'mongoose';
import { buildWhatsAppShareUrl, buildWhatsAppTicketMessage, formatWaMeNumber, } from '@eventflow/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { NotificationLogModel } from './notification.model.js';
import { BookingModel } from '../bookings/booking.model.js';
import { TicketModel } from '../tickets/ticket.model.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { NotFoundError } from '../../utils/errors.js';
export { formatWaMeNumber };
export const buildManualWhatsAppMessage = buildWhatsAppTicketMessage;
export const buildWaMeUrl = buildWhatsAppShareUrl;
export async function updateManualWhatsAppShareStatus(params) {
    const booking = await BookingModel.findById(params.bookingId);
    if (!booking)
        throw new NotFoundError('Booking not found');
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
        const preview = buildManualWhatsAppMessage({
            participantName: booking.primaryContact.fullName,
            bookingReference: booking.bookingReference,
            ticketId: ticket?.ticketId,
            groupSize: ticket?.groupSize ?? booking.totalTickets,
            eventName: event.name,
            eventSubtitle: event.subtitle,
            venueName: event.venue.name,
            venueCity: event.venue.city,
            doorsOpenTime: event.doorsOpenTime,
            ticketLink,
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
    return { booking: booking.toObject() };
}
export async function getManualShareQueueOverview(params) {
    const baseFilter = { status: 'PAID' };
    const filter = { ...baseFilter };
    if (params.status === 'SENT') {
        filter.whatsappShareStatus = 'SENT';
    }
    else if (params.status === 'NOT_SENT') {
        filter.whatsappShareStatus = { $ne: 'SENT' };
    }
    if (params.search?.trim()) {
        const q = params.search.trim();
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const digitsOnly = q.replace(/[^0-9]/g, '');
        const mobilePattern = digitsOnly.length >= 4 ? digitsOnly.slice(-10) : null;
        const matchingTickets = await TicketModel.find({
            $or: [
                { ticketId: new RegExp(escaped, 'i') },
                ...(mobilePattern ? [{ attendeeMobile: new RegExp(mobilePattern, 'i') }] : []),
            ],
        })
            .select('bookingId')
            .lean();
        const bookingIds = matchingTickets.map((t) => t.bookingId);
        filter.$or = [
            { bookingReference: new RegExp(escaped, 'i') },
            { 'primaryContact.fullName': new RegExp(escaped, 'i') },
            { 'primaryContact.mobile': new RegExp(mobilePattern || escaped, 'i') },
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
        .select('ticketId secureReference bookingId status attendeeName attendeeMobile ticketTypeName groupSize')
        .sort({ createdAt: -1 })
        .lean();
    const ticketByBooking = new Map();
    for (const t of tickets) {
        const key = String(t.bookingId);
        if (!ticketByBooking.has(key))
            ticketByBooking.set(key, t);
    }
    const frontendBase = env.FRONTEND_URL.replace(/\/+$/, '');
    const items = bookings.map((b) => {
        const ticket = ticketByBooking.get(String(b._id)) ?? null;
        const registeredName = (b.primaryContact?.fullName || ticket?.attendeeName || '').trim();
        const registeredMobile = (b.primaryContact?.mobile || ticket?.attendeeMobile || '').trim();
        const ticketLink = ticket ? `${frontendBase}/ticket/${ticket.secureReference}` : null;
        const shareMessage = buildManualWhatsAppMessage({
            participantName: registeredName,
            bookingReference: b.bookingReference,
            ticketId: ticket?.ticketId,
            groupSize: ticket?.groupSize ?? b.totalTickets,
            eventName: event.name,
            eventSubtitle: event.subtitle,
            venueName: event.venue.name,
            venueCity: event.venue.city,
            doorsOpenTime: event.doorsOpenTime,
            ticketLink,
        });
        const sanitizedTicket = ticket
            ? {
                _id: ticket._id,
                ticketId: ticket.ticketId,
                secureReference: ticket.secureReference,
                bookingId: ticket.bookingId,
                status: ticket.status,
                attendeeName: ticket.attendeeName,
                ticketTypeName: ticket.ticketTypeName,
                groupSize: ticket.groupSize,
            }
            : null;
        return {
            ...b,
            registeredName,
            registeredMobile,
            whatsappShareStatus: b.whatsappShareStatus ?? 'NOT_SENT',
            ticket: sanitizedTicket,
            shareMessage,
            waMeUrl: buildWaMeUrl(registeredMobile, shareMessage),
            ticketLink,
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
export async function sendOtpNotification(params) {
    logger.info({ mobile: params.mobile }, '[MANUAL MODE] Verification OTP issued (automatic WhatsApp dispatch is disabled)');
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
//# sourceMappingURL=notification.service.js.map