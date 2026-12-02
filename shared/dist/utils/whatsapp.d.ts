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
export declare function formatWaMeNumber(rawMobile?: string | null): string;
/**
 * Formats a clean, warm, scannable WhatsApp greeting + ticket URL message (without image URLs).
 */
export declare function buildWhatsAppTicketMessage(params: WhatsAppTicketMessageParams): string;
export declare function buildWhatsAppShareUrl(mobile: string | null | undefined, message: string): string | null;
//# sourceMappingURL=whatsapp.d.ts.map