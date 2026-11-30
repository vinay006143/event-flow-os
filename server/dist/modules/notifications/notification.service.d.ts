import { type INotificationLog } from './notification.model.js';
interface EphemeralMediaEntry {
    buffer: Buffer;
    mimeType: string;
    filename: string;
    expiresAt: number;
}
export declare function getPublicBackendUrl(): string;
export declare function getEphemeralMedia(mediaId: string): EphemeralMediaEntry | null;
export declare function getWelcomePosterBuffer(): Promise<Buffer | null>;
export interface NotificationAttachment {
    filename: string;
    mimeType: string;
    buffer?: Buffer;
    url?: string;
    cid?: string;
}
export interface AdminAttachmentInput {
    filename?: string;
    mimeType?: string;
    dataUrl?: string;
    url?: string;
}
export declare function formatTwilioWhatsAppAddress(raw: string): string;
export declare function dispatchRegistrationGreetingNotification(bookingId: string): Promise<INotificationLog | null>;
export declare function dispatchBookingTicketsNotifications(bookingId: string): Promise<INotificationLog[]>;
export declare function sendOtpNotification(params: {
    mobile: string;
    otp: string;
}): Promise<void>;
export declare function retryNotificationById(logId: string): Promise<INotificationLog>;
export type BroadcastAudience = 'ALL_ACTIVE' | 'CHECKED_IN' | 'NOT_CHECKED_IN' | 'TICKET_TYPE';
export declare function previewBroadcastRecipients(params: {
    audience: BroadcastAudience;
    ticketTypeId?: string;
}): Promise<{
    attendeeCount: number;
    uniqueWhatsAppCount: number;
    whatsappMode: "development" | "twilio";
}>;
export declare function broadcastAdminAnnouncement(params: {
    channels?: Array<'WHATSAPP'>;
    audience: BroadcastAudience;
    ticketTypeId?: string;
    subject: string;
    message: string;
    attachment?: AdminAttachmentInput;
}): Promise<{
    recipientCount: number;
    whatsapp: {
        attempted: number;
        sent: number;
        failed: number;
    };
    attachment: {
        filename: string;
        mimeType: string;
        sizeBytes: number | undefined;
        url: string | undefined;
    } | null;
}>;
export {};
//# sourceMappingURL=notification.service.d.ts.map