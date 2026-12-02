import type { Request } from 'express';
import { type AdminConfirmPaymentInput, type AdminCreateBookingInput, type BookingStatus, type CreateBookingInput } from '@eventflow/shared';
import { type IBooking } from './booking.model.js';
import { AttendeeModel } from '../attendees/attendee.model.js';
export declare function transitionBookingStatus(bookingId: string, toStatus: BookingStatus, options?: {
    reason?: string;
    actor?: string;
}): Promise<IBooking>;
export declare function createBookingFromReservation(input: CreateBookingInput, req?: Request): Promise<{
    booking: IBooking;
    attendees: Awaited<ReturnType<typeof AttendeeModel.find>>;
    retrievalToken: string;
}>;
export declare function createAdminBooking(input: AdminCreateBookingInput, actor: {
    id: string;
    email: string;
}, req?: Request): Promise<{
    booking: (IBooking & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | (import("mongoose").FlattenMaps<IBooking> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    });
    attendees: import("mongoose").MergeType<import("mongoose").Document<unknown, {}, import("../attendees/attendee.model.js").IAttendee, {}, {}> & import("../attendees/attendee.model.js").IAttendee & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }, Omit<Record<string, unknown>, "_id">>[];
    payment: import("mongoose").Document<unknown, {}, import("../payments/payment.model.js").IPayment, {}, {}> & import("../payments/payment.model.js").IPayment & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    };
    ticket: import("../tickets/ticket.model.js").ITicket | (import("mongoose").FlattenMaps<import("../tickets/ticket.model.js").ITicket> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null;
    retrievalToken: string;
}>;
export declare function confirmAdminBookingPayment(bookingId: string, input: AdminConfirmPaymentInput, actor: {
    id: string;
    email: string;
}, req?: Request): Promise<{
    booking: IBooking & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    };
    attendees: (import("mongoose").FlattenMaps<import("../attendees/attendee.model.js").IAttendee> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    })[];
    payment: (import("mongoose").FlattenMaps<import("../payments/payment.model.js").IPayment> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null;
    ticket: (import("mongoose").FlattenMaps<import("../tickets/ticket.model.js").ITicket> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null;
} | {
    booking: (import("mongoose").FlattenMaps<IBooking> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null;
    attendees: (import("mongoose").FlattenMaps<import("../attendees/attendee.model.js").IAttendee> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    })[];
    payment: import("../payments/payment.model.js").IPayment & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    };
    ticket: import("../tickets/ticket.model.js").ITicket | (import("mongoose").FlattenMaps<import("../tickets/ticket.model.js").ITicket> & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null;
}>;
export declare function finalizeReservationToSold(booking: IBooking): Promise<void>;
export declare function deleteBookingCascade(bookingId: string, actor: {
    id: string;
    email: string;
}, req?: Request): Promise<{
    bookingReference: string;
    deletedTickets: number;
    deletedAttendees: number;
}>;
export declare function deleteAttendeeCascade(attendeeId: string, actor: {
    id: string;
    email: string;
}, req?: Request): Promise<{
    bookingReference: string;
    deletedBooking: boolean;
}>;
//# sourceMappingURL=booking.service.d.ts.map