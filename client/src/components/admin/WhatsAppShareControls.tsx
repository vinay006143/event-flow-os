import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Download, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../services/api';
import { Button, StatusBadge } from '../ui/primitives';

export function formatWaMeDigits(rawMobile?: string | null): string {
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

export function getTicketDownloadHref(secureReference: string, format: 'pdf' | 'png'): string {
  const apiBase = import.meta.env.VITE_API_BASE_URL || '/api/v1';
  return `${apiBase}/tickets/pass/${secureReference}/download?format=${format}`;
}

function getTicketAbsoluteUrl(secureReference: string, format?: 'pdf' | 'png'): string | null {
  if (!secureReference || typeof window === 'undefined') return null;
  const origin = window.location.origin;
  if (!format) {
    return `${origin}/ticket/${secureReference}`;
  }
  const href = getTicketDownloadHref(secureReference, format);
  return href.startsWith('http') ? href : `${origin}${href}`;
}

export function buildParticipantWhatsAppMessage(params: {
  participantName: string;
  bookingReference: string;
  ticketId?: string | null;
  groupSize?: number;
  secureReference?: string | null;
  eventName?: string | null;
  venueName?: string | null;
  venueCity?: string | null;
  doorsOpenTime?: string | null;
  customMessage?: string | null;
}): string {
  if (params.customMessage?.trim()) return params.customMessage.trim();

  const ticketLink = params.secureReference ? getTicketAbsoluteUrl(params.secureReference) : null;
  const imagePassUrl = params.secureReference ? getTicketAbsoluteUrl(params.secureReference, 'png') : null;

  const lines = [`Hello ${params.participantName || 'Participant'},`, ''];

  if (params.eventName) {
    const venueText = [params.venueName, params.venueCity].filter(Boolean).join(', ');
    lines.push(`Event: ${params.eventName}${venueText ? ` — ${venueText}` : ''}`);
  }
  if (params.doorsOpenTime) {
    lines.push(`Timing: ${params.doorsOpenTime}`);
  }

  lines.push(`Registration ID: ${params.ticketId || params.bookingReference}`);
  lines.push(
    `Booking Reference: ${params.bookingReference}${
      params.groupSize && params.groupSize > 1 ? ` (${params.groupSize} Members)` : ''
    }`,
  );

  if (ticketLink) {
    lines.push(`Ticket Link: ${ticketLink}`);
  }
  if (imagePassUrl) {
    lines.push(`Ticket Image URL: ${imagePassUrl}`);
  }

  lines.push('');
  lines.push('Please find your official event image pass attached.');

  return lines.join('\n');
}

export function buildWaMeLink(mobile: string | null | undefined, message: string): string | null {
  const digits = formatWaMeDigits(mobile);
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

function triggerFileDownload(href: string, filename: string) {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export interface WhatsAppShareStatusBadgeProps {
  status?: string | null;
  sharedAt?: string | null;
}

export function WhatsAppShareStatusBadge({ status = 'NOT_SENT', sharedAt }: WhatsAppShareStatusBadgeProps) {
  const isSent = String(status || 'NOT_SENT').toUpperCase() === 'SENT';
  return (
    <div className="space-y-0.5">
      <StatusBadge status={isSent ? 'SENT' : 'NOT_SENT'} />
      {isSent && sharedAt && (
        <div className="text-[11px] text-stone-500 whitespace-nowrap">
          {new Date(sharedAt).toLocaleString()}
        </div>
      )}
    </div>
  );
}

export interface WhatsAppShareControlsProps {
  bookingId?: string | null;
  participantName: string;
  mobile?: string | null;
  bookingReference: string;
  ticketId?: string | null;
  secureReference?: string | null;
  groupSize?: number;
  whatsappShareStatus?: string | null;
  customMessage?: string | null;
  onStatusUpdated?: () => void;
}

export function WhatsAppShareControls({
  bookingId,
  participantName,
  mobile,
  bookingReference,
  ticketId,
  secureReference,
  groupSize,
  whatsappShareStatus = 'NOT_SENT',
  customMessage,
  onStatusUpdated,
}: WhatsAppShareControlsProps) {
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const { data: publicEvent } = useQuery({
    queryKey: ['public-event'],
    queryFn: async () => (await api.get('/event/public')).data.data,
    staleTime: 5 * 60_000,
  });

  const isSent = String(whatsappShareStatus || 'NOT_SENT').toUpperCase() === 'SENT';

  const messageText = buildParticipantWhatsAppMessage({
    participantName,
    bookingReference,
    ticketId,
    groupSize,
    secureReference,
    eventName: publicEvent?.name,
    venueName: publicEvent?.venue?.name,
    venueCity: publicEvent?.venue?.city,
    doorsOpenTime: publicEvent?.doorsOpenTime,
    customMessage,
  });

  const waMeHref = buildWaMeLink(mobile, messageText);

  const handleSendWhatsApp = () => {
    if (!waMeHref) {
      toast.error('Valid participant mobile number required');
      return;
    }

    if (secureReference) {
      triggerFileDownload(
        getTicketDownloadHref(secureReference, 'png'),
        `${ticketId || bookingReference}-pass.png`,
      );
    }

    window.open(waMeHref, '_blank', 'noopener,noreferrer');
    toast.info('Image pass (PNG) downloaded — attach the image in WhatsApp, send, then click Mark as Sent.');
  };

  const handleMarkAsSent = async () => {
    if (!bookingId || isSent) return;
    setUpdatingStatus(true);
    try {
      await api.patch(`/bookings/${bookingId}/whatsapp-status`, { sent: true });
      toast.success('Ticket marked as Sent');
      onStatusUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const compactActionClass =
    'inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={handleSendWhatsApp}
        disabled={!waMeHref}
        className={`${compactActionClass} bg-emerald-600 text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50`}
      >
        <MessageCircle className="h-3.5 w-3.5" />
        Send WhatsApp
      </button>

      {secureReference ? (
        <>
          <a
            href={getTicketDownloadHref(secureReference, 'pdf')}
            download={`${ticketId || bookingReference}.pdf`}
            className={`${compactActionClass} border border-stone-300 bg-white text-stone-700 hover:bg-stone-50`}
          >
            <Download className="h-3.5 w-3.5" />
            Download PDF
          </a>
          <a
            href={getTicketDownloadHref(secureReference, 'png')}
            download={`${ticketId || bookingReference}.png`}
            className={`${compactActionClass} border border-stone-300 bg-white text-stone-700 hover:bg-stone-50`}
          >
            <Download className="h-3.5 w-3.5" />
            Download PNG
          </a>
        </>
      ) : (
        <>
          <Button type="button" size="sm" variant="outline" disabled className="h-7 px-2.5 text-xs">
            <Download className="h-3.5 w-3.5" />
            Download PDF
          </Button>
          <Button type="button" size="sm" variant="outline" disabled className="h-7 px-2.5 text-xs">
            <Download className="h-3.5 w-3.5" />
            Download PNG
          </Button>
        </>
      )}

      {bookingId && (
        <Button
          type="button"
          size="sm"
          variant={isSent ? 'outline' : 'secondary'}
          disabled={isSent || updatingStatus}
          onClick={handleMarkAsSent}
          className="h-7 rounded-lg px-2.5 text-xs whitespace-nowrap"
        >
          <Check className="h-3.5 w-3.5" />
          {updatingStatus ? 'Saving...' : isSent ? 'Sent' : 'Mark as Sent'}
        </Button>
      )}
    </div>
  );
}
