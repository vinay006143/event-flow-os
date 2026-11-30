import { canTransitionBooking } from '@eventflow/shared';
import { BookingModel } from './booking.model.js';
import { AttendeeModel } from '../attendees/attendee.model.js';
import { ReservationModel } from '../reservations/reservation.model.js';
import { TicketTypeModel } from '../ticket-types/ticket-type.model.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { consumePromoCodeAtomically, validateAndCalculatePromo, } from '../promo-codes/promo-code.service.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { generateBookingReference, randomToken, sha256 } from '../../utils/crypto.js';
import { recordAudit } from '../audit/audit.service.js';
import { dispatchRegistrationGreetingNotification } from '../notifications/notification.service.js';
import { logger } from '../../config/logger.js';
export async function transitionBookingStatus(bookingId, toStatus, options) {
    const booking = await BookingModel.findById(bookingId);
    if (!booking)
        throw new NotFoundError('Booking not found');
    if (!canTransitionBooking(booking.status, toStatus)) {
        throw new ConflictError(`Invalid booking state transition from ${booking.status} to ${toStatus}`, 'INVALID_STATE_TRANSITION');
    }
    const fromStatus = booking.status;
    if (fromStatus === toStatus)
        return booking;
    booking.status = toStatus;
    if (toStatus === 'PAID' && !booking.paidAt)
        booking.paidAt = new Date();
    if (toStatus === 'CANCELLED' && !booking.cancelledAt)
        booking.cancelledAt = new Date();
    booking.history.push({
        fromStatus,
        toStatus,
        reason: options?.reason,
        actor: options?.actor ?? 'system',
        at: new Date(),
    });
    await booking.save();
    return booking;
}
export async function createBookingFromReservation(input, req) {
    if (input.idempotencyKey) {
        const existing = await BookingModel.findOne({ idempotencyKey: input.idempotencyKey });
        if (existing) {
            const attendees = await AttendeeModel.find({ bookingId: existing._id }).sort({ attendeeIndex: 1 });
            const freshToken = randomToken(24);
            existing.retrievalTokenHash = sha256(freshToken);
            await existing.save();
            return { booking: existing, attendees, retrievalToken: freshToken };
        }
    }
    const eventConfig = await getOrCreateEventConfig();
    if (!eventConfig.operations.registrationOpen || !eventConfig.operations.salesOpen) {
        throw new BadRequestError('Event registration is currently paused', 'REGISTRATION_PAUSED');
    }
    const reservation = await ReservationModel.findById(input.reservationId);
    if (!reservation) {
        throw new NotFoundError('Reservation not found');
    }
    if (reservation.status !== 'ACTIVE') {
        throw new BadRequestError(`Reservation is ${reservation.status}`, 'RESERVATION_NOT_ACTIVE');
    }
    if (reservation.expiresAt <= new Date()) {
        throw new BadRequestError('Your ticket reservation has expired. Please select tickets again.', 'RESERVATION_EXPIRED');
    }
    // Build group member slots from primaryContact when explicit per-attendee details are omitted
    const effectiveAttendees = input.attendees && input.attendees.length > 0
        ? input.attendees
        : (() => {
            const generated = [];
            let memberNum = 1;
            for (const item of reservation.items) {
                for (let q = 0; q < item.quantity; q++) {
                    generated.push({
                        ticketTypeId: String(item.ticketTypeId),
                        fullName: memberNum === 1
                            ? input.primaryContact.fullName
                            : `${input.primaryContact.fullName} — Member ${memberNum}`,
                        mobile: input.primaryContact.mobile,
                    });
                    memberNum += 1;
                }
            }
            return generated;
        })();
    // Verify attendee counts match reserved ticket categories exactly
    if (effectiveAttendees.length !== reservation.totalQuantity) {
        throw new BadRequestError(`Expected ${reservation.totalQuantity} attendee records, received ${effectiveAttendees.length}`, 'ATTENDEE_COUNT_MISMATCH');
    }
    const reservedByType = new Map();
    for (const item of reservation.items) {
        reservedByType.set(String(item.ticketTypeId), {
            qty: item.quantity,
            name: item.ticketTypeName,
            code: item.ticketTypeCode,
            unitPrice: item.unitPrice,
        });
    }
    const providedCountByType = new Map();
    for (const att of effectiveAttendees) {
        providedCountByType.set(att.ticketTypeId, (providedCountByType.get(att.ticketTypeId) ?? 0) + 1);
    }
    for (const [ttId, meta] of reservedByType.entries()) {
        if (providedCountByType.get(ttId) !== meta.qty) {
            throw new BadRequestError(`Attendee allocation mismatch for ${meta.name}`, 'ATTENDEE_CATEGORY_MISMATCH');
        }
    }
    // Validate dynamic registration fields per attendee (when custom fields or explicit attendees exist)
    const enabledFields = eventConfig.registrationFields.filter((f) => f.enabled);
    for (let idx = 0; idx < effectiveAttendees.length; idx++) {
        const att = effectiveAttendees[idx];
        for (const field of enabledFields) {
            if (field.categoryRestrictions &&
                field.categoryRestrictions.length > 0 &&
                !field.categoryRestrictions.includes(att.ticketTypeId)) {
                continue;
            }
            const val = field.key === 'fullName'
                ? att.fullName
                : field.key === 'age'
                    ? att.age
                    : field.key === 'mobile'
                        ? att.mobile
                        : field.key === 'email'
                            ? att.email
                            : att.customFields?.[field.key];
            if (field.required && (val === undefined || val === null || val === '')) {
                throw new BadRequestError(`Attendee #${idx + 1}: "${field.label}" is required`, 'REQUIRED_REGISTRATION_FIELD');
            }
            if (field.type === 'number' && val !== undefined && val !== '') {
                const num = Number(val);
                if (Number.isNaN(num)) {
                    throw new BadRequestError(`Attendee #${idx + 1}: "${field.label}" must be a number`);
                }
                if (field.min !== undefined && num < field.min) {
                    throw new BadRequestError(`Attendee #${idx + 1}: "${field.label}" must be at least ${field.min}`);
                }
                if (field.max !== undefined && num > field.max) {
                    throw new BadRequestError(`Attendee #${idx + 1}: "${field.label}" must be at most ${field.max}`);
                }
            }
        }
    }
    // Re-evaluate promo code on server with primaryContact.mobile (enforces perUserLimit)
    const promoCodeStr = input.promoCode ?? reservation.promoCode;
    let discountAmount = 0;
    let appliedPromoId;
    let appliedPromoCode;
    if (promoCodeStr) {
        const promoResult = await validateAndCalculatePromo({
            code: promoCodeStr,
            items: reservation.items.map((i) => ({
                ticketTypeId: String(i.ticketTypeId),
                unitPrice: i.unitPrice,
                quantity: i.quantity,
            })),
            userMobile: input.primaryContact.mobile,
        });
        discountAmount = promoResult.discountAmount;
        appliedPromoId = String(promoResult.promoCode._id);
        appliedPromoCode = promoResult.promoCode.code;
    }
    const finalAmount = Math.max(0, reservation.subtotalAmount - discountAmount);
    const retrievalToken = randomToken(24);
    const bookingReference = generateBookingReference(eventConfig.eventCode);
    const booking = await BookingModel.create({
        bookingReference,
        reservationId: reservation._id,
        primaryContact: input.primaryContact,
        items: reservation.items,
        totalTickets: reservation.totalQuantity,
        subtotalAmount: reservation.subtotalAmount,
        discountAmount,
        finalAmount,
        currency: 'INR',
        promoCode: appliedPromoCode,
        status: 'RESERVED',
        whatsappOptIn: input.whatsappOptIn,
        retrievalTokenHash: sha256(retrievalToken),
        idempotencyKey: input.idempotencyKey,
        history: [{ toStatus: 'RESERVED', actor: 'public', reason: 'Booking created from reservation', at: new Date() }],
    });
    if (appliedPromoId && appliedPromoCode) {
        try {
            await consumePromoCodeAtomically({
                promoCodeId: appliedPromoId,
                code: appliedPromoCode,
                bookingId: String(booking._id),
                userMobile: input.primaryContact.mobile,
                userEmail: input.primaryContact.email || undefined,
                discountApplied: discountAmount,
            });
        }
        catch (err) {
            await BookingModel.deleteOne({ _id: booking._id });
            throw err;
        }
    }
    const attendeeDocs = effectiveAttendees.map((att, index) => {
        const meta = reservedByType.get(att.ticketTypeId);
        return {
            bookingId: booking._id,
            bookingReference: booking.bookingReference,
            ticketTypeId: att.ticketTypeId,
            ticketTypeName: meta.name,
            ticketTypeCode: meta.code,
            attendeeIndex: index + 1,
            fullName: att.fullName,
            age: att.age,
            mobile: att.mobile,
            email: att.email || input.primaryContact.email || undefined,
            customFields: att.customFields ?? {},
            status: 'ACTIVE',
        };
    });
    const attendees = await AttendeeModel.insertMany(attendeeDocs);
    await recordAudit({
        actorRole: 'public',
        action: 'BOOKING_CREATED',
        entityType: 'Booking',
        entityId: String(booking._id),
        entityReference: booking.bookingReference,
        req,
        metadata: { totalTickets: booking.totalTickets, finalAmount: booking.finalAmount },
    });
    // Automatically dispatch WhatsApp Thank-You greeting with event welcome poster attachment
    try {
        await dispatchRegistrationGreetingNotification(String(booking._id));
    }
    catch (notifErr) {
        logger.warn({ err: notifErr, bookingId: booking._id }, 'Registration greeting notification failed');
    }
    return { booking, attendees, retrievalToken };
}
export async function finalizeReservationToSold(booking) {
    const reservation = await ReservationModel.findOneAndUpdate({ _id: booking.reservationId, status: 'ACTIVE' }, { $set: { status: 'CONVERTED', convertedBookingId: booking._id } }, { new: true });
    if (reservation) {
        for (const item of reservation.items) {
            await TicketTypeModel.updateOne({ _id: item.ticketTypeId }, {
                $inc: {
                    reservedQuantity: -item.quantity,
                    soldQuantity: item.quantity,
                },
            });
        }
    }
}
//# sourceMappingURL=booking.service.js.map