import { type IBooking } from '../bookings/booking.model.js';
/**
 * Formats a participant mobile number into international digit format expected by https://wa.me/<digits>.
 */
export declare function formatWaMeNumber(raw: string): string;
export declare function buildManualWhatsAppMessage(params: {
    participantName: string;
    bookingReference: string;
    ticketId?: string | null;
    groupSize?: number;
    eventName: string;
    eventSubtitle?: string;
    venueName?: string;
    venueCity?: string;
    ticketLink?: string | null;
}): string;
export declare function buildWaMeUrl(mobile: string, message: string): string | null;
export declare function updateManualWhatsAppShareStatus(params: {
    bookingId: string;
    sent: boolean;
    adminUserId: string;
    note?: string;
}): Promise<{
    booking: IBooking;
}>;
export interface ManualShareOverviewResult {
    items: Array<Record<string, unknown>>;
    total: number;
    summary: {
        totalPaid: number;
        sentCount: number;
        notSentCount: number;
    };
}
export declare function getManualShareQueueOverview(params: {
    status?: 'NOT_SENT' | 'SENT';
    search?: string;
    skip: number;
    limit: number;
}): Promise<ManualShareOverviewResult>;
export declare function sendOtpNotification(params: {
    mobile: string;
    otp: string;
}): Promise<void>;
//# sourceMappingURL=notification.service.d.ts.map