import { useEffect, useRef, useState } from "react";
import QRCode from "react-qr-code";
import { CheckCircle2, MapPin, Calendar, X } from "lucide-react";
import { checkinApi, type EventTicket } from "@/lib/api";
import { getErrorMessage } from "@/lib/utils";

/** Full-screen ticket with the student's check-in QR code for one event. */
export function TicketDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [ticket, setTicket] = useState<EventTicket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Move focus into the dialog, stop the page behind from scrolling, and
    // give focus back to the button that opened it when closing.
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus();
    };
  }, []);

  useEffect(() => {
    checkinApi.ticket(slug).then(setTicket).catch((err: unknown) => setError(getErrorMessage(err)));
  }, [slug]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Your event ticket"
        className="relative w-full max-w-sm rounded-2xl bg-card p-6 text-center shadow-warm"
        onClick={(e) => e.stopPropagation()}
      >
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Close ticket" className="absolute right-3 top-3 rounded-lg p-2 text-muted-foreground hover:bg-muted">
          <X className="h-5 w-5" />
        </button>

        {error && <p role="alert" className="py-10 text-destructive">{error}</p>}
        {!ticket && !error && <p className="py-16 text-muted-foreground">Loading your ticket…</p>}

        {ticket && (
          <>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Your ticket</p>
            <h2 className="mt-1 font-display text-xl font-bold text-foreground">{ticket.event_title}</h2>
            <div className="mt-2 flex flex-wrap justify-center gap-3 text-sm text-muted-foreground">
              {ticket.display_date && <span className="flex items-center gap-1"><Calendar className="h-3.5 w-3.5" />{ticket.display_date}{ticket.time ? `, ${ticket.time}` : ""}</span>}
              {ticket.venue && <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{ticket.venue}</span>}
            </div>

            {ticket.checked_in_at ? (
              <div className="my-6 flex flex-col items-center gap-2 rounded-xl bg-green-50 p-6 text-green-700">
                <CheckCircle2 className="h-12 w-12" />
                <p className="font-semibold">You're checked in</p>
                <p className="text-sm">{new Date(ticket.checked_in_at).toLocaleString()}</p>
              </div>
            ) : (
              <div className="my-6 inline-block rounded-xl bg-white p-4" role="img" aria-label={`QR code for check-in code ${ticket.code}`}>
                <QRCode value={ticket.code} size={208} aria-hidden="true" />
              </div>
            )}

            <p className="text-sm text-muted-foreground">Check-in code</p>
            <p className="font-mono text-2xl font-bold tracking-[0.2em] text-foreground">{ticket.code}</p>
            <p className="mt-1 text-sm text-muted-foreground">{ticket.full_name}</p>
            {!ticket.checked_in_at && (
              <p className="mt-4 text-xs text-muted-foreground">Show this at the entrance. Turn your screen brightness up if the scan doesn't work.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
