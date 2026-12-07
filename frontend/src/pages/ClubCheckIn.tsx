import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import QrScanner from "qr-scanner";
import { ArrowLeft, Camera, CameraOff, CheckCircle2, AlertTriangle, XCircle, ScanLine } from "lucide-react";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { checkinApi, type CheckInList } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { clubSidebarLinks } from "@/lib/clubSidebar";
import { getErrorMessage } from "@/lib/utils";

type Result =
  | { kind: "ok"; name: string }
  | { kind: "repeat"; name: string; at: string | null }
  | { kind: "error"; message: string };

// A ticket held in front of the camera is read many times a second. Ignore
// repeat reads of the ticket we just handled for this long; after that (or once
// another ticket was scanned) it is checked again, so a reused ticket is caught.
const SAME_TICKET_WINDOW_MS = 30_000;

/**
 * Check-in desk for one event. The organiser scans students' ticket QR codes
 * with the phone camera, or types the code if the camera can't read it.
 */
const ClubCheckInDesk = ({ slug }: { slug: string }) => {
  const { user } = useAuth();
  const [data, setData] = useState<CheckInList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<QrScanner | null>(null);
  const busyRef = useRef(false);
  const lastHandled = useRef<{ key: string; at: number }>({ key: "", at: 0 });

  const refresh = useCallback(() => {
    checkinApi.list(slug).then(setData).catch((err: unknown) => setLoadError(getErrorMessage(err)));
  }, [slug]);

  useEffect(refresh, [refresh]);

  const submit = useCallback(async (raw: string, fromCamera = false) => {
    const value = raw.trim();
    if (!value || busyRef.current) return;
    const key = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (fromCamera && key === lastHandled.current.key && Date.now() - lastHandled.current.at < SAME_TICKET_WINDOW_MS) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await checkinApi.checkIn(slug, value);
      setResult(res.status === "checked_in"
        ? { kind: "ok", name: res.full_name }
        : { kind: "repeat", name: res.full_name, at: res.checked_in_at });
      if (res.status === "checked_in" && "vibrate" in navigator) navigator.vibrate(120);
      setCode("");
      refresh();
    } catch (err: unknown) {
      setResult({ kind: "error", message: getErrorMessage(err) });
    } finally {
      lastHandled.current = { key, at: Date.now() };
      busyRef.current = false;
      setBusy(false);
    }
  }, [slug, refresh]);

  const stopCamera = useCallback(() => {
    scannerRef.current?.destroy();
    scannerRef.current = null;
    setCameraOn(false);
  }, []);

  const startCamera = async () => {
    if (starting || scannerRef.current) return;
    setCameraError(null);
    if (!window.isSecureContext) {
      setCameraError("The camera only works on a secure (https) page. Type the code instead.");
      return;
    }
    setStarting(true);
    try {
      if (!(await QrScanner.hasCamera())) {
        setCameraError("No camera found on this device. Type the code instead.");
        return;
      }
      if (!videoRef.current) return; // left the page while checking
      const scanner = new QrScanner(
        videoRef.current,
        (scan) => void submit(scan.data, true),
        { returnDetailedScanResult: true, highlightScanRegion: true, preferredCamera: "environment" },
      );
      scannerRef.current = scanner;
      await scanner.start();
      setCameraOn(true);
    } catch {
      stopCamera();
      setCameraError("Couldn't open the camera. Allow camera access in your browser, or type the code instead.");
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => stopCamera, [stopCamera]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit(code);
  };

  const resultBanner = (
    <>

              {result?.kind === "ok" && (
                <div className="flex items-center gap-3 rounded-2xl border border-green-200 bg-green-50 p-4 text-green-800">
                  <CheckCircle2 className="h-8 w-8 shrink-0" />
                  <div><p className="font-semibold">{result.name}</p><p className="text-sm">Checked in</p></div>
                </div>
              )}
              {result?.kind === "repeat" && (
                <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
                  <AlertTriangle className="h-8 w-8 shrink-0" />
                  <div>
                    <p className="font-semibold">{result.name}</p>
                    <p className="text-sm">Already checked in{result.at ? ` at ${new Date(result.at).toLocaleTimeString()}` : ""}</p>
                  </div>
                </div>
              )}
              {result?.kind === "error" && (
                <div role="alert" className="flex items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-destructive">
                  <XCircle className="h-8 w-8 shrink-0" />
                  <p className="text-sm font-medium">{result.message}</p>
                </div>
              )}
                </>
  );

  const percent = data && data.total_registered > 0 ? Math.round((data.total_checked_in / data.total_registered) * 100) : 0;

  return (
    <DashboardLayout sidebarLinks={clubSidebarLinks} roleLabel="Club Admin" userName={user?.full_name || "Club Admin"}>
      <div className="mx-auto max-w-3xl space-y-6">
        <Link to="/club/attendance" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary">
          <ArrowLeft className="h-4 w-4" /> Attendance
        </Link>

        {loadError ? (
          <div role="alert" className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6 text-destructive">{loadError}</div>
        ) : !data ? (
          <Skeleton className="h-28 rounded-2xl" />
        ) : (
          <div className="rounded-2xl border border-border bg-card p-5 shadow-card">
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Check-in</p>
            <h1 className="font-display text-2xl font-bold text-foreground">{data.event_title}</h1>
            <p className="text-sm text-muted-foreground">{[data.display_date, data.venue].filter(Boolean).join(" · ")}</p>
            <div className="mt-4 flex items-end justify-between">
              <p className="font-display text-3xl font-bold text-foreground">
                {data.total_checked_in}<span className="text-lg text-muted-foreground"> / {data.total_registered} checked in</span>
              </p>
              <p className="font-semibold text-primary">{percent}%</p>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-hero-gradient transition-all" style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}

        {/* On phones the result sits above the camera, so it's visible while scanning. */}
        <div aria-live="polite" className="md:hidden">{resultBanner}</div>

        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-card">
            <h2 className="flex items-center gap-2 font-display font-semibold text-foreground"><ScanLine className="h-5 w-5 text-primary" /> Scan ticket</h2>
            <div className="relative aspect-square overflow-hidden rounded-xl bg-muted">
              {/* Keep the video in the layout even before the camera starts: the
                  scanner library hides a video that isn't visible when it's set up. */}
              <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
              {!cameraOn && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted p-4 text-center text-sm text-muted-foreground">
                  <Camera className="h-10 w-10 opacity-40" />
                  Point the camera at a student's ticket QR code.
                </div>
              )}
            </div>
            {cameraOn ? (
              <Button variant="heroOutline" className="w-full rounded-xl" onClick={stopCamera}>
                <CameraOff className="mr-2 h-4 w-4" /> Stop camera
              </Button>
            ) : (
              <Button variant="hero" className="w-full rounded-xl" disabled={starting} onClick={() => void startCamera()}>
                <Camera className="mr-2 h-4 w-4" /> {starting ? "Starting camera…" : "Start camera"}
              </Button>
            )}
            {cameraError && <p role="alert" className="text-sm text-destructive">{cameraError}</p>}

            <form onSubmit={onSubmit} className="space-y-2 pt-2">
              <label htmlFor="checkin-code" className="text-sm font-medium text-foreground">Or type the code</label>
              <div className="flex gap-2">
                <Input
                  id="checkin-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="K7Q2-M9XD"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={12}
                  className="font-mono tracking-widest"
                />
                <Button type="submit" variant="hero" className="rounded-xl" disabled={busy || !code.trim()}>Check in</Button>
              </div>
            </form>
          </section>

          <section className="space-y-3">
            <div aria-live="polite" className="hidden md:block">{resultBanner}</div>
            <div className="rounded-2xl border border-border bg-card p-5 shadow-card">
              <h2 className="mb-3 font-display font-semibold text-foreground">Recent check-ins</h2>
              {!data || data.attendees.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nobody has checked in yet.</p>
              ) : (
                <ul className="max-h-80 space-y-2 overflow-y-auto">
                  {data.attendees.map((a, i) => (
                    <li key={`${a.full_name}-${a.checked_in_at}-${i}`} className="flex items-center justify-between text-sm">
                      <span className="text-foreground">{a.full_name}</span>
                      <span className="text-muted-foreground">{new Date(a.checked_in_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      </div>
    </DashboardLayout>
  );
};

/** Remounts the desk when the slug changes, so camera state never carries over. */
const ClubCheckIn = () => {
  const { slug = "" } = useParams();
  return <ClubCheckInDesk key={slug} slug={slug} />;
};

export default ClubCheckIn;
