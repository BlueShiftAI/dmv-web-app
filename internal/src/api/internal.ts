import { api } from "./client";

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface DocumentRecord {
  id: string;
  original_filename: string;
  storage_filename: string;
  mime_type: string;
  size_bytes: number;
  status: "uploaded_pending" | "reviewed" | "needs_replacement";
  checklist_item_id: string | null;
  created_at: string;
  reviewed_at: string | null;
  staff_notes: string | null;
}

export interface DocumentReviewResponse {
  document_id: string;
  previous_status: string;
  new_status: string;
  reviewed_by: string;
  reviewed_at: string;
  note: string | null;
}


export interface AdminUser {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  created_at: string | null;
}

export interface CaseResponse {
  id: string;
  user_id: string;
  status: string;
  scenario: string;
  vin: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Staff notes recorded at rejection (null until staff writes them). */
  staff_notes: string | null;
  /** ISO-8601 submission timestamp. Null for pre-migration cases. */
  submitted_at: string | null;
}

export interface ChecklistItemResponse {
  id: string;
  requirement_key: string;
  label: string;
  description: string | null;
  is_required: boolean;
  is_conditional: boolean;
  condition_note: string | null;
  status: string;
}

export interface DraftResponse {
  id: string;
  case_id: string;
  form_type: string;
  data: Record<string, unknown>;
  version: number;
  is_complete: boolean;
  updated_at: string;
  metadata: {
    key: string;
    label: string;
    description: string;
    disclaimer: string;
    sections: Array<{ key: string; label: string }>;
  };
}

export interface LocationResponse {
  id: string;
  name: string;
  city: string;
  is_demo: boolean;
}

export interface QueueEntryDetail {
  id: string;
  case_id: string;
  location_id: string;
  status: string;
  position: number | null;
  is_walk_in: boolean;
  checked_in_at: string | null;
  called_at: string | null;
  service_started_at: string | null;
  service_completed_at: string | null;
  flagged: boolean;
  wait_minutes: number | null;
  service_minutes: number | null;
}

export interface AppointmentItem {
  id: string;
  case_id: string;
  confirmation_code: string;
  status: string;
  start_time: string;
  is_checked_in: boolean;
}

export interface MetricsResponse {
  location_id: string;
  period_hours: number;
  total_completed: number;
  total_no_shows: number;
  total_doc_delays: number;
  median_wait_minutes: number | null;
  p90_wait_minutes: number | null;
  median_service_minutes: number | null;
  p90_service_minutes: number | null;
  completions_by_hour: Array<{ hour: number; completed: number; avg_service_minutes: number | null }>;
  disclaimer: string;
}

// ---------------------------------------------------------------------------
// Admin: user management
// ---------------------------------------------------------------------------

export const listStaffAccounts = () =>
  api.get<AdminUser[]>("/api/admin/users").then((r) => r.data);

export const createStaffAccount = (data: {
  email: string;
  full_name: string;
  password: string;
}) =>
  api.post<AdminUser>("/api/admin/users", { ...data, role: "staff" }).then((r) => r.data);

export const setStaffAccountActive = (userId: string, is_active: boolean) =>
  api.patch<AdminUser>(`/api/admin/users/${userId}`, { is_active }).then((r) => r.data);

// ---------------------------------------------------------------------------
// Admin: locations (for location picker used by staff)
// ---------------------------------------------------------------------------

export const listLocations = () =>
  api.get<LocationResponse[]>("/api/admin/locations").then((r) => r.data);

// ---------------------------------------------------------------------------
// Staff: cases
// ---------------------------------------------------------------------------

export const listPendingCases = () =>
  api.get<CaseResponse[]>("/api/cases/pending").then((r) => r.data);

export const getCase = (caseId: string) =>
  api.get<CaseResponse>(`/api/cases/${caseId}`).then((r) => r.data);

export const getChecklist = (caseId: string) =>
  api.get<ChecklistItemResponse[]>(`/api/cases/${caseId}/checklist`).then((r) => r.data);

export const getCaseDraft = (caseId: string) =>
  api.get<DraftResponse>(`/api/cases/${caseId}/draft`).then((r) => r.data);

/**
 * Fetches a document file with the Authorization header (axios) and returns a
 * temporary blob object URL. The caller is responsible for calling
 * URL.revokeObjectURL() when done.
 */
export const fetchDocumentBlob = async (
  caseId: string,
  docId: string,
): Promise<{ url: string; mimeType: string }> => {
  const res = await api.get<Blob>(
    `/api/cases/${caseId}/documents/${docId}/file`,
    { responseType: "blob" },
  );
  const url = URL.createObjectURL(res.data);
  return { url, mimeType: res.data.type };
};

export const updateCaseStatus = (caseId: string, status: string, staffNotes?: string) =>
  api
    .patch<CaseResponse>(`/api/cases/${caseId}/status`, { status, staff_notes: staffNotes })
    .then((r) => r.data);

// ---------------------------------------------------------------------------
// Staff: document review
// ---------------------------------------------------------------------------

export const listCaseDocuments = (caseId: string) =>
  api.get<DocumentRecord[]>(`/api/cases/${caseId}/documents`).then((r) => r.data);

export const reviewDocument = (
  caseId: string,
  docId: string,
  status: "reviewed" | "needs_replacement",
  note?: string,
) =>
  api
    .patch<DocumentReviewResponse>(
      `/api/cases/${caseId}/documents/${docId}/review`,
      { status, note: note ?? null },
    )
    .then((r) => r.data);

// ---------------------------------------------------------------------------
// Staff: queue controls
// ---------------------------------------------------------------------------

export const getStaffQueue = (locationId: string) =>
  api.get<QueueEntryDetail[]>(`/api/staff/queue/${locationId}`).then((r) => r.data);

export const queueAction = (entryId: string, verb: string) =>
  api.post(`/api/staff/queue/${entryId}/${verb}`).then((r) => r.data);

// ---------------------------------------------------------------------------
// Staff: appointments
// ---------------------------------------------------------------------------

export const getStaffAppointments = (locationId: string) =>
  api.get<AppointmentItem[]>(`/api/staff/appointments/${locationId}`).then((r) => r.data);

// ---------------------------------------------------------------------------
// Staff: metrics
// ---------------------------------------------------------------------------

export const getMetrics = (locationId: string, hours: number) =>
  api.get<MetricsResponse>(`/api/staff/metrics/${locationId}?hours=${hours}`).then((r) => r.data);
