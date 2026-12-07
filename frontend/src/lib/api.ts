// ============================================================
// CampusConnect API Client
// All requests go through this file — no Supabase anywhere
// ============================================================

const BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api/v1";

// ── Token management ─────────────────────────────────────────
export const getAccessToken = () => localStorage.getItem("cc_access_token");
export const getRefreshToken = () => localStorage.getItem("cc_refresh_token");

export const setTokens = (access: string, refresh: string) => {
  localStorage.setItem("cc_access_token", access);
  localStorage.setItem("cc_refresh_token", refresh);
};

export const clearTokens = () => {
  localStorage.removeItem("cc_access_token");
  localStorage.removeItem("cc_refresh_token");
  localStorage.removeItem("cc_user");
};

export const setUser = (user: object) => {
  localStorage.setItem("cc_user", JSON.stringify(user));
};

export const getUser = () => {
  const u = localStorage.getItem("cc_user");
  return u ? JSON.parse(u) : null;
};

// ── Core fetch wrapper ────────────────────────────────────────
async function request<T>(
  path: string,
  options: RequestInit = {},
  auth = false
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (auth) {
    const token = getAccessToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });

  // Auto-refresh on 401
  if (res.status === 401 && auth) {
    const refreshed = await tryRefresh();
    if (refreshed) {
      headers["Authorization"] = `Bearer ${getAccessToken()}`;
      const retry = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers,
      });
      if (!retry.ok) throw new Error("Session expired. Please log in again.");
      return retry.json();
    } else {
      clearTokens();
      window.location.href = "/login";
      throw new Error("Session expired.");
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(formatDetail(err.detail));
  }

  if (res.status === 204) return null as T;
  return res.json();
}

// FastAPI sends validation errors (422) as a list of {msg} objects.
function formatDetail(detail: unknown): string {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    const msg = (detail[0] as { msg?: unknown })?.msg;
    if (typeof msg === "string") return msg.replace(/^Value error, /, "");
  }
  return "Something went wrong.";
}

async function tryRefresh(): Promise<boolean> {
  const refresh = getRefreshToken();
  if (!refresh) return false;
  try {
    const res = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refresh }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    setTokens(data.access_token, data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

// ── Auth API ──────────────────────────────────────────────────
export const authApi = {
  register: (data: {
    email: string;
    password: string;
    full_name: string;
    role?: string;
    registration_number?: string;
    branch?: string;
    year_of_study?: string;
  }) => request<AuthResponse>("/auth/register", {
    method: "POST",
    body: JSON.stringify(data),
  }),

  login: (email: string, password: string) =>
    request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  logout: (refresh_token: string) =>
    request<null>("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refresh_token }),
    }, true),

  me: () => request<UserProfile>("/auth/me", {}, true),
};

// ── Events API ────────────────────────────────────────────────
export const eventsApi = {
  getAll: (params?: { category?: string; status?: string }) => {
    const qs = params
      ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "") as [string, string][]).toString()
      : "";
    return request<Event[]>(`/events/${qs}`, {}, true);
  },

  getBySlug: (slug: string) =>
    request<Event>(`/events/${slug}`, {}, true),

  create: (data: CreateEventPayload) =>
    request<Event>("/events/", {
      method: "POST",
      body: JSON.stringify(data),
    }, true),

  register: (slug: string, data: RegisterEventPayload) =>
    request<{ message: string }>(`/events/${slug}/register`, {
      method: "POST",
      body: JSON.stringify(data),
    }, true),

  getRegistrations: (slug: string) =>
    request<Registration[]>(`/events/${slug}/registrations`, {}, true),

  getProposals: () =>
    request<Proposal[]>("/events/admin/proposals", {}, true),

  reviewProposal: (proposalId: string, data: { status: string; admin_notes?: string }) =>
    request<{ message: string }>(`/events/admin/proposals/${proposalId}/review`, {
      method: "POST",
      body: JSON.stringify(data),
    }, true),
};

// ── Clubs API ─────────────────────────────────────────────────
export const clubsApi = {
  getAll: (params?: { faculty?: string; department?: string; category?: string }) => {
    const qs = params
      ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "") as [string, string][]).toString()
      : "";
    return request<Club[]>(`/clubs/${qs}`);
  },

  getBySlug: (slug: string) =>
    request<Club>(`/clubs/${slug}`),

  getMembers: (slug: string) =>
    request<ClubMember[]>(`/clubs/${slug}/members`),

  getEvents: (slug: string) =>
    request<Event[]>(`/clubs/${slug}/events`),

  update: (slug: string, data: Partial<Club>) =>
    request<Club>(`/clubs/${slug}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }, true),
};

// ── Types ─────────────────────────────────────────────────────
export interface AuthResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  role: string;
  user_id: string;
  full_name: string;
}

export interface UserProfile {
  id: string;
  email: string;
  role: string;
  is_verified: boolean;
  full_name: string;
  registration_number: string | null;
  branch: string | null;
  year_of_study: string | null;
  avatar_url: string | null;
}

export interface Event {
  id: string;
  slug: string;
  title: string;
  tagline: string | null;
  description: string | null;
  banner_url: string | null;
  display_date: string | null;
  event_date: string | null;
  time: string | null;
  venue: string | null;
  category: string;
  organizer_name: string | null;
  organizer_club: string | null;
  max_capacity: number;
  is_paid: boolean;
  ticket_price: number | null;
  color: string | null;
  status: string;
  approval_status: string;
  certificate_uploaded: boolean;
  created_at: string;
  registration_count: number;
  is_registered: boolean;
}

export interface Club {
  id: string;
  slug: string;
  name: string;
  short_name: string | null;
  faculty: string;
  department: string;
  category: string;
  description: string | null;
  long_description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  members_count: number;
  fee: number;
  faculty_advisor: string | null;
  faculty_email: string | null;
  founded_year: number | null;
  instagram_url: string | null;
  linkedin_url: string | null;
  email: string | null;
  is_active: boolean;
}

export interface ClubMember {
  id: string;
  user_id: string;
  club_id: string;
  role: string;
  department: string | null;
  year: string | null;
  joined_at: string;
  full_name: string | null;
  avatar_url: string | null;
}

export interface Registration {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  year_of_study: string | null;
  branch: string | null;
  registered_at: string;
}

export interface Proposal {
  proposal_id: string;
  event_id: string;
  event_title: string;
  event_date: string;
  venue: string;
  category: string;
  submitted_by: string;
  submitted_at: string;
  status: string;
}

export interface CreateEventPayload {
  title: string;
  tagline?: string;
  description?: string;
  banner_url?: string;
  display_date?: string;
  event_date?: string;
  time?: string;
  venue?: string;
  category: string;
  organizer_name?: string;
  organizer_club?: string;
  max_capacity: number;
  is_paid: boolean;
  ticket_price?: number;
  color?: string;
  club_id?: string;
}

export interface RegisterEventPayload {
  full_name: string;
  email: string;
  phone?: string;
  year_of_study?: string;
  branch?: string;
}

// ── Club Admin API ────────────────────────────────────────────────────────
export const clubAdminApi = {
  getMyClub: () => request<ClubAdminProfile>("/club-admin/my-club", {}, true),
  getStats: () => request<ClubStats>("/club-admin/stats", {}, true),
  getEvents: () => request<ClubAdminEvent[]>("/club-admin/events", {}, true),
  getCompletedEvents: () => request<CompletedEvent[]>("/club-admin/completed-events", {}, true),
  getMembers: () => request<ClubAdminMember[]>("/club-admin/members", {}, true),
  getBudget: () => request<BudgetData>("/club-admin/budget", {}, true),
  addBudgetEntry: (data: BudgetEntryPayload) => request<{ message: string }>("/club-admin/budget", { method: "POST", body: JSON.stringify(data) }, true),
  getAttendance: () => request<AttendanceData[]>("/club-admin/attendance", {}, true),
};

export interface ClubAdminProfile {
  id: string; slug: string; name: string; short_name: string | null;
  description: string | null; faculty: string; department: string;
  category: string; members_count: number; fee: number;
  faculty_advisor: string | null; founded_year: number | null;
  logo_url: string | null; admin_name: string; admin_email: string; admin_reg_no: string | null;
}

export interface ClubStats {
  total_events: number; completed_events: number; approved_events: number;
  pending_approval: number; total_registrations: number;
  member_registrations: number; event_registrations: number;
  club_members: number; certificates_issued: number; certificates_pending: number;
}

export interface ClubAdminEvent {
  id: string; slug: string; title: string; display_date: string | null;
  event_date: string | null; venue: string | null; category: string;
  status: string; approval_status: string; max_capacity: number;
  registration_count: number; certificate_uploaded: boolean;
  color: string | null; banner_url: string | null; description: string | null; organizer_club: string | null;
}

export interface CompletedEvent {
  id: string; slug: string; title: string; display_date: string | null;
  venue: string | null; description: string | null; banner_url: string | null;
  registration_count: number; certificate_uploaded: boolean;
  winners: { position: string; name: string; reg_no: string; team_name: string | null }[];
}

export interface ClubAdminMember {
  id: string; user_id: string; role: string; department: string | null;
  year: string | null; joined_at: string; full_name: string; email: string; registration_number: string | null;
}

export interface BudgetData {
  total_inflow: number; total_outflow: number; net_balance: number;
  entries: { id: string; event_name: string; type: string; category: string; amount: number; description: string | null; date: string }[];
}

export interface BudgetEntryPayload {
  event_name: string; type: string; category: string; amount: number; description?: string; date: string;
}

export interface AttendanceData {
  event_id: string; event_slug: string; event_title: string;
  display_date: string | null; status: string; approval_status?: string;
  total_registered: number; total_attended: number; attendance_rate: number;
}

// ── Admin API ─────────────────────────────────────────────────────────────
export const adminApi = {
  getStats: () => request<AdminStats>("/admin/stats", {}, true),
  getEvents: (params?: { status?: string; category?: string; approval?: string }) => {
    const filtered = params ? Object.entries(params).filter(([, v]) => v != null && v !== "") as [string, string][] : [];
    const qs = filtered.length > 0 ? "?" + new URLSearchParams(filtered).toString() : "";
    return request<AdminEvent[]>(`/admin/events${qs}`, {}, true);
  },
  getStudents: () => request<AdminStudent[]>("/admin/students", {}, true),
  setUserRole: (userId: string, role: "student" | "club_admin", clubSlug?: string) =>
    request<{ id: string; email: string; role: string; club_slug: string | null }>(`/admin/users/${userId}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role, club_slug: clubSlug || null }),
    }, true),
  getClubs: (faculty?: string) => {
    const qs = faculty ? `?faculty=${faculty}` : "";
    return request<AdminClub[]>(`/admin/clubs${qs}`, {}, true);
  },
};

export interface AdminStats {
  total_clubs: number; total_students: number; total_events: number;
  pending_proposals: number; approved_events: number; total_registrations: number;
  faculties: number; departments: number;
  events_by_category: { category: string; count: number }[];
  clubs_by_faculty: { faculty: string; count: number }[];
}

export interface AdminEvent {
  id: string; slug: string; title: string; display_date: string | null;
  venue: string | null; category: string; status: string; approval_status: string;
  max_capacity: number; registration_count: number; organizer_club: string | null;
  created_by_name: string; color: string | null;
}

export interface AdminStudent {
  id: string; email: string; is_verified: boolean; created_at: string;
  full_name: string; registration_number: string | null;
  branch: string | null; year_of_study: string | null; events_registered: number;
}

export interface AdminClub {
  id: string; slug: string; name: string; short_name: string | null;
  faculty: string; department: string; category: string;
  members_count: number; is_active: boolean; description: string | null;
}

// ── Payments (Razorpay) ──────────────────────────────────────
export interface ClubMembershipOrder {
  order_id: string;
  amount: number; // paise
  currency: string;
  key_id: string;
  club_slug: string;
  club_name: string;
  prefill_name: string;
  prefill_email: string;
}

export interface RazorpayCheckoutResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface PaymentVerification {
  status: "paid";
  club_slug: string;
  club_name: string;
  payment_id: string;
}

export const paymentsApi = {
  createClubMembershipOrder: (clubSlug: string) =>
    request<ClubMembershipOrder>("/payments/club-membership/order", {
      method: "POST",
      body: JSON.stringify({ club_slug: clubSlug }),
    }, true),

  verify: (result: RazorpayCheckoutResult & { year?: string; branch?: string }) =>
    request<PaymentVerification>("/payments/verify", {
      method: "POST",
      body: JSON.stringify(result),
    }, true),
};

// ── Club admin requests ──────────────────────────────────────
export type RequestStatus = "pending" | "approved" | "rejected";

export interface ClubAdminRequest {
  id: string;
  club_slug: string;
  club_name: string;
  position: string;
  message: string | null;
  status: RequestStatus;
  admin_notes: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface ClubAdminRequestForAdmin extends ClubAdminRequest {
  user_id: string;
  student_name: string;
  student_email: string;
  registration_number: string | null;
}

export const clubAdminRequestsApi = {
  positions: () => request<string[]>("/club-admin-requests/positions"),

  mine: () => request<ClubAdminRequest[]>("/club-admin-requests/mine", {}, true),

  create: (data: { club_slug: string; position: string; message?: string }) =>
    request<ClubAdminRequest>("/club-admin-requests", { method: "POST", body: JSON.stringify(data) }, true),

  listForAdmin: (status: RequestStatus = "pending") =>
    request<ClubAdminRequestForAdmin[]>(`/admin/club-admin-requests?status_filter=${status}`, {}, true),

  review: (id: string, data: { status: "approved" | "rejected"; admin_notes?: string }) =>
    request<ClubAdminRequest>(`/admin/club-admin-requests/${id}/review`, { method: "POST", body: JSON.stringify(data) }, true),
};

// ── Chat assistant ────────────────────────────────────────────
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export const chatApi = {
  // The server only reads the latest turns, so only those are sent.
  send: (messages: ChatTurn[]) =>
    request<{ reply: string }>("/chat", { method: "POST", body: JSON.stringify({ messages: messages.slice(-12) }) }, true),
};

// ── Event check-in (QR) ───────────────────────────────────────
export interface EventTicket {
  code: string;
  event_title: string;
  event_slug: string;
  display_date: string | null;
  time: string | null;
  venue: string | null;
  full_name: string;
  checked_in_at: string | null;
}

export interface CheckInResult {
  status: "checked_in" | "already_checked_in";
  full_name: string;
  checked_in_at: string | null;
  total_registered: number;
  total_checked_in: number;
}

export interface CheckInList {
  event_title: string;
  event_slug: string;
  display_date: string | null;
  venue: string | null;
  total_registered: number;
  total_checked_in: number;
  attendees: { full_name: string; checked_in_at: string }[];
}

export const checkinApi = {
  ticket: (slug: string) => request<EventTicket>(`/events/${slug}/ticket`, {}, true),
  checkIn: (slug: string, code: string) =>
    request<CheckInResult>(`/club-admin/events/${slug}/check-in`, { method: "POST", body: JSON.stringify({ code }) }, true),
  list: (slug: string) => request<CheckInList>(`/club-admin/events/${slug}/check-ins`, {}, true),
};
