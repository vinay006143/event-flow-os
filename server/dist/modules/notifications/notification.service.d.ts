import { buildWhatsAppShareUrl, buildWhatsAppTicketMessage, formatWaMeNumber } from '@eventflow/shared';
import { type IBooking } from '../bookings/booking.model.js';
export { formatWaMeNumber };
export declare const buildManualWhatsAppMessage: typeof buildWhatsAppTicketMessage;
export declare const buildWaMeUrl: typeof buildWhatsAppShareUrl;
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