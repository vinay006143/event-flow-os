import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Clock, Ticket, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../../services/api';
import { formatCurrency } from '../../../lib/utils';
import { Button, Card, Input } from '../../../components/ui/primitives';
import { BookingStepper } from '../components/BookingStepper';
import { usePublicEvent } from '../layouts/PublicLayout';

interface ReservationItem {
  ticketTypeId: string;
  ticketTypeName: string;
  ticketTypeCode: string;
  quantity: number;
  unitPrice: number;
}

interface ReservationData {
  _id: string;
  reservationCode: string;
  items: ReservationItem[];
  totalQuantity: number;
  subtotalAmount: number;
  discountAmount: number;
  finalAmount: number;
  promoCode?: string;
  expiresAt: string;
}

function normalizeMobileInput(raw: string): string {
  return raw.trim().replace(/[\s()-]/g, '').replace(/^0+(?=\d{10}$)/, '');
}

export function RegisterPage() {
  const navigate = useNavigate();
  const { data: event } = usePublicEvent();
  const [reservation, setReservation] = useState<ReservationData | null>(() => {
    try {
      const raw = sessionStorage.getItem('efo_active_reservation');
      return raw ? (JSON.parse(raw) as ReservationData) : null;
    } catch {
      return null;
    }
  });
  const [reservationExpired, setReservationExpired] = useState(false);
  const [reholding, setReholding] = useState(false);

  // Verify held reservation is still active on server (handles restarts / 15-min TTL expiry cleanly)
  useEffect(() => {
    if (!reservation?._id) return;
    let cancelled = false;
    api
      .get(`/reservations/${reservation._id}`)
      .then((res) => {
        if (cancelled) return;
        const fresh = res.data.data as ReservationData & { status?: string };
        if (fresh.status !== 'ACTIVE' || new Date(fresh.expiresAt).getTime() <= Date.now()) {
          setReservationExpired(true);
          sessionStorage.removeItem('efo_active_reservation');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReservationExpired(true);
          sessionStorage.removeItem('efo_active_reservation');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reservation?._id]);

  const handleReholdReservation = async () => {
    if (!reservation?.items?.length) {
      navigate('/tickets');
      return;
    }
    setReholding(true);
    try {
      const res = await api.post('/reservations', {
        items: reservation.items.map((i) => ({
          ticketTypeId: i.ticketTypeId,
          quantity: i.quantity,
        })),
        ...(reservation.promoCode ? { promoCode: reservation.promoCode } : {}),
      });
      const fresh = res.data.data as ReservationData;
      sessionStorage.setItem('efo_active_reservation', JSON.stringify(fresh));
      setReservation(fresh);
      setReservationExpired(false);
      toast.success('Seats re-held! Complete booking details below.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to re-hold seats');
      navigate('/tickets');
    } finally {
      setReholding(false);
    }
  };

  const [primaryContact, setPrimaryContact] = useState({
    fullName: '',
    mobile: '',
  });
  const [whatsappOptIn, setWhatsappOptIn] = useState(true);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reservation) return;
    if (!acceptedTerms) {
      toast.error('Please accept the Terms & Policies to continue');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        reservationId: reservation._id,
        primaryContact: {
          fullName: primaryContact.fullName.trim(),
          mobile: normalizeMobileInput(primaryContact.mobile),
        },
        ...(reservation.promoCode ? { promoCode: reservation.promoCode } : {}),
        whatsappOptIn,
        acceptedTerms: true as const,
      };

      const res = await api.post('/bookings', payload);
      sessionStorage.setItem('efo_active_booking', JSON.stringify(res.data.data));
      navigate('/checkout');
    } catch (err) {
      const apiErr = err as Error & { status?: number; code?: string };
      if (apiErr.status === 404 || /expired|no longer active|not found/i.test(apiErr.message)) {
        sessionStorage.removeItem('efo_active_reservation');
        setReservationExpired(true);
      }
      toast.error(apiErr.message || 'Please enter valid primary member details');
    } finally {
      setSubmitting(false);
    }
  };

  if (event?.operations?.registrationOpen === false) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <Card className="border-red-300 bg-red-50/70 p-8">
          <h2 className="text-xl font-bold text-red-900">Admin suspended registrations</h2>
          <p className="mt-2 text-sm text-red-800">
            Online participant registrations are currently suspended by the event administrator.
            Please check back later or contact the organizer desk.
          </p>
          <div className="mt-5 flex justify-center gap-3">
            <Link
              to="/"
              className="inline-block rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white"
            >
              Back to Event Home
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (!reservation || reservationExpired) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <Card className="p-8">
          <h2 className="text-xl font-bold text-stone-900">
            {reservationExpired ? 'Ticket Hold Expired or Reset' : 'No Active Ticket Reservation'}
          </h2>
          <p className="mt-2 text-sm text-stone-600">
            {reservationExpired
              ? 'Your previous seat hold expired or the server restarted. Re-hold your selected passes or choose new tickets.'
              : 'Select your ticket categories first to hold inventory and enter primary booking details.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            {reservationExpired && reservation?.items?.length ? (
              <Button type="button" onClick={handleReholdReservation} disabled={reholding}>
                {reholding ? 'Re-holding Passes...' : 'Re-hold Same Passes'}
              </Button>
            ) : null}
            <Link
              to="/tickets"
              onClick={() => sessionStorage.removeItem('efo_active_reservation')}
              className="inline-block rounded-xl bg-amber-700 px-5 py-2.5 text-sm font-semibold text-white"
            >
              Go to Ticket Selection
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:py-10">
      <BookingStepper currentStep={2} />
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="font-sacred text-xs font-bold uppercase tracking-widest text-amber-800">Step 2 of 3</span>
          <h1 className="font-display mt-1 text-3xl font-bold text-stone-900 sm:text-4xl">Primary Member Details</h1>
          <p className="text-sm text-stone-600">
            1 Group QR Pass will be issued covering all {reservation.totalQuantity} member(s).
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900">
          <Clock className="h-4 w-4" />
          Held until {new Date(reservation.expiresAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
            <div className="flex items-center gap-2.5">
              <UserCheck className="h-5 w-5 text-amber-700" />
              <div>
                <h2 className="text-lg font-bold text-stone-900">Primary Booking Holder</h2>
                <p className="text-xs text-stone-500">
                  Receives booking confirmation, the Group QR Pass on WhatsApp, and OTP retrieval access.
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">
              <Ticket className="h-3.5 w-3.5" />
              Group Capacity: {reservation.totalQuantity}
            </span>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700">Full Name *</label>
              <Input
                required
                placeholder="Primary member full name"
                value={primaryContact.fullName}
                onChange={(e) => setPrimaryContact((p) => ({ ...p, fullName: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700">Phone Number (WhatsApp) *</label>
              <Input
                required
                type="tel"
                placeholder="10-digit WhatsApp number"
                value={primaryContact.mobile}
                onChange={(e) => setPrimaryContact((p) => ({ ...p, mobile: e.target.value }))}
              />
            </div>
          </div>

          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs text-stone-700 space-y-1.5">
            <div className="font-bold uppercase tracking-wider text-stone-500">Passes Included in This Group QR</div>
            <div className="flex flex-wrap gap-2">
              {reservation.items.map((item) => (
                <span key={item.ticketTypeId} className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-semibold text-stone-800">
                  {item.quantity} × {item.ticketTypeName}
                </span>
              ))}
            </div>
          </div>
        </Card>

        <Card className="p-6 space-y-3">
          <label className="flex items-start gap-2.5 text-sm text-stone-700 cursor-pointer">
            <input
              type="checkbox"
              checked={whatsappOptIn}
              onChange={(e) => setWhatsappOptIn(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-stone-300 text-amber-700"
            />
            <span>Send my Group QR Pass &amp; event reminders via WhatsApp.</span>
          </label>
          <label className="flex items-start gap-2.5 text-sm text-stone-700 cursor-pointer">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-stone-300 text-amber-700"
            />
            <span>
              I accept the{' '}
              <Link to="/terms" target="_blank" className="font-semibold text-amber-800 underline">
                Terms & Conditions
              </Link>{' '}
              and{' '}
              <Link to="/refund-policy" target="_blank" className="font-semibold text-amber-800 underline">
                Refund Policy
              </Link>
              .
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-stone-200 pt-4">
            <Button type="button" variant="outline" onClick={() => navigate('/tickets')}>
              <ArrowLeft className="h-4 w-4" /> Back to Passes
            </Button>
            <div className="flex items-center gap-4">
              <div className="text-right">
                <div className="text-xs text-stone-500">Total Payable</div>
                <div className="text-xl font-bold text-stone-900">{formatCurrency(reservation.finalAmount)}</div>
              </div>
              <Button type="submit" size="lg" disabled={submitting}>
                {submitting ? 'Creating Booking...' : 'Review & Checkout'}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </Card>
      </form>
    </div>
  );
}
