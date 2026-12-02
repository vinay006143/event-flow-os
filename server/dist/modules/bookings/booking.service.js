import { canTransitionBooking, } from '@eventflow/shared';
import { BookingModel } from './booking.model.js';
import { AttendeeModel } from '../attendees/attendee.model.js';
import { TicketModel } from '../tickets/ticket.model.js';
import { PaymentModel } from '../payments/payment.model.js';
import { NotificationLogModel } from '../notifications/notification.model.js';
import { CheckinModel } from '../checkins/checkin.model.js';
import { ReservationModel } from '../reservations/reservation.model.js';
import { TicketTypeModel } from '../ticket-types/ticket-type.model.js';
import { storageService } from '../../services/storage.service.js';
import { getOrCreateEventConfig } from '../event/event.service.js';
import { consumePromoCodeAtomically, validateAndCalculatePromo, } from '../promo-codes/promo-code.service.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { generateBookingReference, randomToken, sha256 } from '../../utils/crypto.js';
import { recordAudit } from '../audit/audit.service.js';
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
    if (!eventConfig.operations.registrationOpen) {
        throw new BadRequestError('Admin suspended registrations', 'REGISTRATION_SUSPENDED');
    }
    if (!eventConfig.operations.salesOpen) {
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
    return { booking, attendees, retrievalToken };
}
import { issueTicketsForPaidBooking } from '../tickets/ticket.service.js';
export async function createAdminBooking(input, actor, req) {
    const eventConfig = await getOrCreateEventConfig();
    // Merge duplicate ticketTypeIds
    const grouped = new Map();
    for (const item of input.items) {
        grouped.set(item.ticketTypeId, (grouped.get(item.ticketTypeId) ?? 0) + item.quantity);
    }
    const bookingItems = [];
    for (const [ttId, qty] of grouped.entries()) {
        const tt = await TicketTypeModel.findById(ttId);
        if (!tt) {
            throw new NotFoundError('Selected ticket type not found');
        }
        const available = Math.max(0, tt.capacity - tt.soldQuantity - tt.reservedQuantity);
        if (available < qty) {
            throw new ConflictError(`Only ${available} seat(s) left for ${tt.name}`, 'INSUFFICIENT_INVENTORY');
        }
        bookingItems.push({
            ticketTypeId: tt._id,
            ticketTypeName: tt.name,
            ticketTypeCode: tt.code,
            quantity: qty,
            unitPrice: tt.price,
        });
    }
    const totalTickets = bookingItems.reduce((sum, i) => sum + i.quantity, 0);
    const subtotalAmount = bookingItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
    let discountAmount = 0;
    let appliedPromoId;
    let appliedPromoCode;
    if (input.promoCode) {
        const promoResult = await validateAndCalculatePromo({
            code: input.promoCode,
            items: bookingItems.map((i) => ({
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
    const finalAmount = Math.max(0, subtotalAmount - discountAmount);
    const isPaid = input.paymentStatus === 'PAID';
    // If paid immediately, atomically claim sold inventory first
    const claimedSold = [];
    if (isPaid) {
        try {
            for (const item of bookingItems) {
                const updated = await TicketTypeModel.findOneAndUpdate({
                    _id: item.ticketTypeId,
                    $expr: {
                        $lte: [{ $add: ['$soldQuantity', '$reservedQuantity', item.quantity] }, '$capacity'],
                    },
                }, { $inc: { soldQuantity: item.quantity } }, { new: true });
                if (!updated) {
                    throw new ConflictError(`Not enough seats remaining for ${item.ticketTypeName}`, 'INSUFFICIENT_INVENTORY');
                }
                claimedSold.push({ ticketTypeId: String(item.ticketTypeId), quantity: item.quantity });
            }
        }
        catch (err) {
            for (const c of claimedSold) {
                await adjustTicketTypeInventory(c.ticketTypeId, { soldDelta: -c.quantity });
            }
            throw err;
        }
    }
    const reservation = await ReservationModel.create({
        reservationCode: `ADMRES-${randomToken(4).toUpperCase()}`,
        items: bookingItems,
        totalQuantity: totalTickets,
        subtotalAmount,
        discountAmount,
        finalAmount,
        promoCode: appliedPromoCode,
        status: 'CONVERTED',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    const bookingReference = generateBookingReference(eventConfig.eventCode);
    const retrievalToken = randomToken(24);
    const initialStatus = isPaid ? 'PAID' : 'PENDING_PAYMENT';
    const booking = await BookingModel.create({
        bookingReference,
        reservationId: reservation._id,
        primaryContact: {
            fullName: input.primaryContact.fullName,
            mobile: input.primaryContact.mobile,
            ...(input.primaryContact.email ? { email: input.primaryContact.email } : {}),
        },
        items: bookingItems,
        totalTickets,
        subtotalAmount,
        discountAmount,
        finalAmount,
        currency: 'INR',
        promoCode: appliedPromoCode,
        status: initialStatus,
        ...(isPaid ? { paidAt: new Date() } : {}),
        whatsappOptIn: input.whatsappOptIn,
        retrievalTokenHash: sha256(retrievalToken),
        history: [
            {
                toStatus: initialStatus,
                actor: actor.email,
                reason: isPaid
                    ? `Admin manual registration (Paid)${input.paymentNote ? `: ${input.paymentNote}` : ''}`
                    : `Admin manual registration (Payment Pending)${input.paymentNote ? `: ${input.paymentNote}` : ''}`,
                at: new Date(),
            },
        ],
    });
    reservation.convertedBookingId = booking._id;
    await reservation.save();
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
            await Promise.all([
                BookingModel.deleteOne({ _id: booking._id }),
                ReservationModel.deleteOne({ _id: reservation._id }),
            ]);
            for (const c of claimedSold) {
                await adjustTicketTypeInventory(c.ticketTypeId, { soldDelta: -c.quantity });
            }
            throw err;
        }
    }
    const attendeeDocs = [];
    let memberNum = 1;
    for (const item of bookingItems) {
        for (let q = 0; q < item.quantity; q++) {
            attendeeDocs.push({
                bookingId: booking._id,
                bookingReference: booking.bookingReference,
                ticketTypeId: item.ticketTypeId,
                ticketTypeName: item.ticketTypeName,
                ticketTypeCode: item.ticketTypeCode,
                attendeeIndex: memberNum,
                fullName: memberNum === 1
                    ? input.primaryContact.fullName
                    : `${input.primaryContact.fullName} — Member ${memberNum}`,
                mobile: input.primaryContact.mobile,
                ...(input.primaryContact.email ? { email: input.primaryContact.email } : {}),
                customFields: {},
                status: 'ACTIVE',
            });
            memberNum += 1;
        }
    }
    const attendees = await AttendeeModel.insertMany(attendeeDocs);
    const merchantTxnId = `ADM-${booking.bookingReference}-${randomToken(3).toUpperCase()}`;
    const payment = await PaymentModel.create({
        merchantTransactionId: merchantTxnId,
        bookingId: booking._id,
        bookingReference: booking.bookingReference,
        provider: 'ADMIN_MANUAL',
        amount: finalAmount,
        amountPaise: Math.round(finalAmount * 100),
        currency: 'INR',
        status: isPaid ? 'COMPLETED' : 'PENDING',
        ...(isPaid ? { verifiedAt: new Date() } : {}),
        rawStatusResponse: {
            source: 'ADMIN_PANEL',
            recordedBy: actor.email,
            paymentStatus: input.paymentStatus,
            ...(input.paymentNote ? { note: input.paymentNote } : {}),
        },
    });
    let issuedTickets = [];
    if (isPaid) {
        issuedTickets = await issueTicketsForPaidBooking(String(booking._id));
    }
    await recordAudit({
        actorId: actor.id,
        actorRole: 'admin',
        actorEmail: actor.email,
        action: 'ADMIN_BOOKING_CREATED',
        entityType: 'Booking',
        entityId: String(booking._id),
        entityReference: booking.bookingReference,
        req,
        metadata: {
            totalTickets,
            finalAmount,
            paymentStatus: input.paymentStatus,
            paymentNote: input.paymentNote,
        },
    });
    const refreshedBooking = await BookingModel.findById(booking._id).lean();
    const activeTicket = issuedTickets[0] ??
        (await TicketModel.findOne({
            bookingId: booking._id,
            status: { $in: ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'] },
        }).lean());
    return {
        booking: refreshedBooking ?? booking.toObject(),
        attendees,
        payment,
        ticket: activeTicket ?? null,
        retrievalToken,
    };
}
export async function confirmAdminBookingPayment(bookingId, input, actor, req) {
    const booking = await BookingModel.findById(bookingId);
    if (!booking)
        throw new NotFoundError('Booking not found');
    if (booking.status === 'PAID') {
        const [attendees, payment, ticket] = await Promise.all([
            AttendeeModel.find({ bookingId: booking._id }).sort({ attendeeIndex: 1 }).lean(),
            PaymentModel.findOne({ bookingId: booking._id }).sort({ createdAt: -1 }).lean(),
            TicketModel.findOne({
                bookingId: booking._id,
                status: { $in: ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'] },
            }).lean(),
        ]);
        return { booking: booking.toObject(), attendees, payment, ticket };
    }
    if (!['PENDING_PAYMENT', 'RESERVED', 'FAILED'].includes(booking.status)) {
        throw new ConflictError(`Cannot confirm payment for booking in ${booking.status} state`, 'INVALID_BOOKING_STATE');
    }
    // If there was an active reservation (public flow), convert & move reserved -> sold;
    // otherwise atomically claim soldQuantity directly for admin manual pending registrations.
    const activeRes = await ReservationModel.findOneAndUpdate({ _id: booking.reservationId, status: 'ACTIVE' }, { $set: { status: 'CONVERTED', convertedBookingId: booking._id } }, { new: true });
    if (activeRes) {
        for (const item of activeRes.items) {
            await TicketTypeModel.updateOne({ _id: item.ticketTypeId }, { $inc: { reservedQuantity: -item.quantity, soldQuantity: item.quantity } });
        }
    }
    else {
        const claimedSold = [];
        try {
            for (const item of booking.items) {
                const updated = await TicketTypeModel.findOneAndUpdate({
                    _id: item.ticketTypeId,
                    $expr: {
                        $lte: [{ $add: ['$soldQuantity', '$reservedQuantity', item.quantity] }, '$capacity'],
                    },
                }, { $inc: { soldQuantity: item.quantity } }, { new: true });
                if (!updated) {
                    throw new ConflictError(`Not enough seats remaining for ${item.ticketTypeName}`, 'INSUFFICIENT_INVENTORY');
                }
                claimedSold.push({ ticketTypeId: String(item.ticketTypeId), quantity: item.quantity });
            }
        }
        catch (err) {
            for (const c of claimedSold) {
                await adjustTicketTypeInventory(c.ticketTypeId, { soldDelta: -c.quantity });
            }
            throw err;
        }
    }
    if (booking.status === 'RESERVED' || booking.status === 'FAILED') {
        await transitionBookingStatus(String(booking._id), 'PENDING_PAYMENT', {
            actor: actor.email,
            reason: 'Admin initiating manual payment confirmation',
        });
    }
    await transitionBookingStatus(String(booking._id), 'PAID', {
        actor: actor.email,
        reason: `Admin confirmed payment${input.paymentNote ? `: ${input.paymentNote}` : ''}`,
    });
    let payment = await PaymentModel.findOne({ bookingId: booking._id }).sort({ createdAt: -1 });
    if (payment) {
        payment.status = 'COMPLETED';
        payment.verifiedAt = new Date();
        payment.rawStatusResponse = {
            ...(payment.rawStatusResponse ?? {}),
            source: 'ADMIN_PANEL',
            confirmedBy: actor.email,
            ...(input.paymentNote ? { note: input.paymentNote } : {}),
        };
        await payment.save();
    }
    else {
        payment = await PaymentModel.create({
            merchantTransactionId: `ADM-${booking.bookingReference}-${randomToken(3).toUpperCase()}`,
            bookingId: booking._id,
            bookingReference: booking.bookingReference,
            provider: 'ADMIN_MANUAL',
            amount: booking.finalAmount,
            amountPaise: Math.round(booking.finalAmount * 100),
            currency: booking.currency || 'INR',
            status: 'COMPLETED',
            verifiedAt: new Date(),
            rawStatusResponse: {
                source: 'ADMIN_PANEL',
                confirmedBy: actor.email,
                ...(input.paymentNote ? { note: input.paymentNote } : {}),
            },
        });
    }
    const issuedTickets = await issueTicketsForPaidBooking(String(booking._id));
    await recordAudit({
        actorId: actor.id,
        actorRole: 'admin',
        actorEmail: actor.email,
        action: 'ADMIN_PAYMENT_CONFIRMED',
        entityType: 'Booking',
        entityId: String(booking._id),
        entityReference: booking.bookingReference,
        req,
        metadata: {
            finalAmount: booking.finalAmount,
            paymentNote: input.paymentNote,
        },
    });
    const [refreshedBooking, attendees] = await Promise.all([
        BookingModel.findById(booking._id).lean(),
        AttendeeModel.find({ bookingId: booking._id }).sort({ attendeeIndex: 1 }).lean(),
    ]);
    const activeTicket = issuedTickets[0] ??
        (await TicketModel.findOne({
            bookingId: booking._id,
            status: { $in: ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'] },
        }).lean());
    return {
        booking: refreshedBooking,
        attendees,
        payment: payment.toObject(),
        ticket: activeTicket ?? null,
    };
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
async function adjustTicketTypeInventory(ticketTypeId, deltas) {
    const tt = await TicketTypeModel.findById(ticketTypeId);
    if (!tt)
        return;
    if (deltas.reservedDelta) {
        tt.reservedQuantity = Math.max(0, tt.reservedQuantity + deltas.reservedDelta);
    }
    if (deltas.soldDelta) {
        tt.soldQuantity = Math.max(0, tt.soldQuantity + deltas.soldDelta);
    }
    await tt.save();
}
async function deleteTicketStoredAssets(tickets) {
    for (const t of tickets) {
        if (t.pdfStorageKey) {
            await storageService.deleteObject(t.pdfStorageKey).catch(() => undefined);
        }
        if (t.imageStorageKey) {
            await storageService.deleteObject(t.imageStorageKey).catch(() => undefined);
        }
    }
}
export async function deleteBookingCascade(bookingId, actor, req) {
    const booking = await BookingModel.findById(bookingId);
    if (!booking)
        throw new NotFoundError('Booking not found');
    const [tickets, attendeesCount, activeReservation] = await Promise.all([
        TicketModel.find({ bookingId: booking._id }),
        AttendeeModel.countDocuments({ bookingId: booking._id }),
        ReservationModel.findOne({ _id: booking.reservationId, status: 'ACTIVE' }),
    ]);
    if (activeReservation) {
        activeReservation.status = 'RELEASED';
        await activeReservation.save();
        for (const item of activeReservation.items) {
            await adjustTicketTypeInventory(item.ticketTypeId, { reservedDelta: -item.quantity });
        }
    }
    if (booking.status === 'PAID') {
        const activeTicketCountsByType = new Map();
        for (const t of tickets) {
            if (['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'].includes(t.status)) {
                const qty = t.groupSize ?? 1;
                const key = String(t.ticketTypeId);
                activeTicketCountsByType.set(key, (activeTicketCountsByType.get(key) ?? 0) + qty);
            }
        }
        if (activeTicketCountsByType.size > 0) {
            for (const [typeId, qty] of activeTicketCountsByType.entries()) {
                await adjustTicketTypeInventory(typeId, { soldDelta: -qty });
            }
        }
        else {
            for (const item of booking.items) {
                await adjustTicketTypeInventory(item.ticketTypeId, { soldDelta: -item.quantity });
            }
        }
    }
    await deleteTicketStoredAssets(tickets);
    await Promise.all([
        AttendeeModel.deleteMany({ bookingId: booking._id }),
        TicketModel.deleteMany({ bookingId: booking._id }),
        PaymentModel.deleteMany({ bookingId: booking._id }),
        NotificationLogModel.deleteMany({ bookingId: booking._id }),
        CheckinModel.deleteMany({ bookingId: booking._id }),
        BookingModel.deleteOne({ _id: booking._id }),
    ]);
    await recordAudit({
        actorId: actor.id,
        actorRole: 'admin',
        actorEmail: actor.email,
        action: 'BOOKING_DELETED',
        entityType: 'Booking',
        entityId: String(booking._id),
        entityReference: booking.bookingReference,
        req,
        metadata: {
            previousStatus: booking.status,
            deletedTickets: tickets.length,
            deletedAttendees: attendeesCount,
        },
    });
    return {
        bookingReference: booking.bookingReference,
        deletedTickets: tickets.length,
        deletedAttendees: attendeesCount,
    };
}
export async function deleteAttendeeCascade(attendeeId, actor, req) {
    const attendee = await AttendeeModel.findById(attendeeId);
    if (!attendee)
        throw new NotFoundError('Attendee not found');
    const [booking, remainingSiblings] = await Promise.all([
        BookingModel.findById(attendee.bookingId),
        AttendeeModel.countDocuments({ bookingId: attendee.bookingId, _id: { $ne: attendee._id } }),
    ]);
    if (remainingSiblings === 0 && booking) {
        await deleteBookingCascade(String(booking._id), actor, req);
        return { bookingReference: attendee.bookingReference, deletedBooking: true };
    }
    const relatedTickets = await TicketModel.find({
        $or: [{ attendeeId: attendee._id }, { 'members.attendeeId': attendee._id }],
    });
    let decrementedSold = false;
    for (const ticket of relatedTickets) {
        if (Array.isArray(ticket.members) && ticket.members.length > 1) {
            ticket.members = ticket.members.filter((m) => String(m.attendeeId) !== String(attendee._id));
            ticket.groupSize = ticket.members.length;
            ticket.checkedInCount = ticket.members.filter((m) => m.checkedIn).length;
            ticket.checkedOutCount = ticket.members.filter((m) => m.checkedOut).length;
            if (String(ticket.attendeeId) === String(attendee._id) && ticket.members[0]) {
                ticket.attendeeId = ticket.members[0].attendeeId;
                ticket.attendeeName = ticket.members[0].fullName;
                ticket.attendeeMobile = ticket.members[0].mobile;
            }
            await ticket.save();
            if (!decrementedSold && booking?.status === 'PAID' && attendee.status === 'ACTIVE') {
                await adjustTicketTypeInventory(attendee.ticketTypeId, { soldDelta: -1 });
                decrementedSold = true;
            }
        }
        else {
            await deleteTicketStoredAssets([ticket]);
            await CheckinModel.deleteMany({ ticketDocId: ticket._id });
            await TicketModel.deleteOne({ _id: ticket._id });
            if (!decrementedSold &&
                booking?.status === 'PAID' &&
                ['ISSUED', 'CHECKED_IN', 'CHECKED_OUT'].includes(ticket.status)) {
                await adjustTicketTypeInventory(ticket.ticketTypeId, { soldDelta: -1 });
                decrementedSold = true;
            }
        }
    }
    if (!decrementedSold && booking?.status === 'PAID' && attendee.status === 'ACTIVE') {
        await adjustTicketTypeInventory(attendee.ticketTypeId, { soldDelta: -1 });
    }
    if (booking) {
        booking.totalTickets = Math.max(0, remainingSiblings);
        await booking.save();
    }
    await AttendeeModel.deleteOne({ _id: attendee._id });
    await recordAudit({
        actorId: actor.id,
        actorRole: 'admin',
        actorEmail: actor.email,
        action: 'ATTENDEE_DELETED',
        entityType: 'Attendee',
        entityId: String(attendee._id),
        entityReference: attendee.bookingReference,
        req,
        metadata: { fullName: attendee.fullName, mobile: attendee.mobile },
    });
    return { bookingReference: attendee.bookingReference, deletedBooking: false };
}
//# sourceMappingURL=booking.service.js.map