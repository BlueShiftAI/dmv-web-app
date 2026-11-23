import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  listLocations,
  listPendingCases,
  updateCaseStatus,
  getStaffQueue,
  queueAction,
  getStaffAppointments,
  getMetrics,
  listCaseDocuments,
  reviewDocument,
  type CaseResponse,
  type LocationResponse,
  type QueueEntryDetail,
  type AppointmentItem,
  type MetricsResponse,
  type DocumentRecord,
} from "../api/internal";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtTime(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}
function fmtMins(v: number | null) {
  if (v == null) return "—";
  return `${v} min`;
}

const QUEUE_CHIP: Record<string, string> = {
  waiting:    "bg-yellow-100 text-yellow-800",
  called:     "bg-blue-100 text-blue-700",
  in_service: "bg-green-100 text-green-700",
};

const CASE_CHIP: Record<string, string> = {
  submitted: "bg-blue-100 text-blue-700",
  in_review: "bg-yellow-100 text-yellow-800",
  approved:  "bg-green-100 text-green-700",
  rejected:  "bg-red-100 text-red-700",
};

// ---------------------------------------------------------------------------
// SVG bar chart for completions by hour
// ---------------------------------------------------------------------------

function HourChart({ data }: { data: MetricsResponse["completions_by_hour"] }) {
  if (data.length === 0) {
    return <p className="text-slate-400 text-sm">No completion data for this period.</p>;
  }
  const max = Math.max(...data.map((d) => d.completed), 1);
  const W = 320;
  const H = 80;
  const barW = Math.max(2, Math.floor(W / data.length) - 2);
  return (
    <div>
      <p className="text-xs text-slate-500 mb-2">Completions by hour</p>
      <svg width={W} height={H} aria-label="Completions by hour chart">
        {data.map((d, i) => {
          const h = Math.round((d.completed / max) * (H - 20));
          const x = i * Math.floor(W / data.length);
          return (
            <g key={d.hour}>
              <rect
                x={x}
                y={H - h - 16}
                width={barW}
                height={h}
                fill="#4f46e5"
                opacity={0.8}
              />
              <text
                x={x + barW / 2}
                y={H - 2}
                textAnchor="middle"
                fontSize={8}
                fill="#64748b"
              >
                {d.hour}h
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab type
// ---------------------------------------------------------------------------

type Tab = "cases" | "queue" | "appointments" | "metrics";

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function StaffCasesPage() {
  const [locations, setLocations] = useState<LocationResponse[]>([]);
  const [locationId, setLocationId] = useState("");
  const [tab, setTab] = useState<Tab>("cases");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  // Cases tab
  const [pendingCases, setPendingCases] = useState<CaseResponse[]>([]);
  const [caseLoading, setCaseLoading] = useState<string | null>(null);
  const [staffNotesInput, setStaffNotesInput] = useState<Record<string, string>>({});
  // Document review sub-panel
  const [expandedCase, setExpandedCase] = useState<string | null>(null);
  const [caseDocs, setCaseDocs] = useState<Record<string, DocumentRecord[]>>({});
  const [docLoading, setDocLoading] = useState<string | null>(null);
  const [correctionNote, setCorrectionNote] = useState<Record<string, string>>({});
  const [docActionLoading, setDocActionLoading] = useState<string | null>(null);

  // Queue tab
  const [entries, setEntries] = useState<QueueEntryDetail[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Appointments tab
  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);

  // Metrics tab
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [metricHours, setMetricHours] = useState(24);

  // ── load locations ─────────────────────────────────────────────────────────
  useEffect(() => {
    listLocations()
      .then((locs) => {
        setLocations(locs);
        if (locs.length > 0) setLocationId(locs[0].id);
      })
      .catch(() => setError("Could not load locations."));
  }, []);

  // ── load cases on mount ───────────────────────────────────────────────────
  useEffect(() => { fetchCases(); }, []);

  // ── auto-refresh queue ────────────────────────────────────────────────────
  useEffect(() => {
    if (!locationId) return;
    if (pollRef.current) clearInterval(pollRef.current);
    if (tab === "queue") {
      fetchQueue(locationId);
      pollRef.current = setInterval(() => fetchQueue(locationId), 10_000);
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [locationId, tab]);

  // ── tab switch fetches ────────────────────────────────────────────────────
  useEffect(() => {
    if (!locationId) return;
    if (tab === "appointments") fetchAppointments(locationId);
    if (tab === "metrics") fetchMetricsData(locationId, metricHours);
  }, [tab, locationId]);

  // ── fetchers ──────────────────────────────────────────────────────────────
  const fetchCases = async () => {
    setLoading(true);
    try {
      const data = await listPendingCases();
      setPendingCases(data);
      setError(null);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Failed to load cases.");
    } finally {
      setLoading(false);
    }
  };

  const fetchQueue = async (lid: string) => {
    try {
      const data = await getStaffQueue(lid);
      setEntries(data);
      setError(null);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Failed to load queue.");
    }
  };

  const fetchAppointments = async (lid: string) => {
    setLoading(true);
    try {
      const data = await getStaffAppointments(lid);
      setAppointments(data);
      setError(null);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Failed to load appointments.");
    } finally {
      setLoading(false);
    }
  };

  const fetchMetricsData = async (lid: string, hours: number) => {
    setLoading(true);
    try {
      const data = await getMetrics(lid, hours);
      setMetrics(data);
      setError(null);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Failed to load metrics.");
    } finally {
      setLoading(false);
    }
  };

  // ── document review ────────────────────────────────────────────────────────
  const toggleDocs = async (caseId: string) => {
    if (expandedCase === caseId) {
      setExpandedCase(null);
      return;
    }
    setExpandedCase(caseId);
    if (caseDocs[caseId]) return; // already loaded
    setDocLoading(caseId);
    try {
      const docs = await listCaseDocuments(caseId);
      setCaseDocs((prev) => ({ ...prev, [caseId]: docs }));
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Failed to load documents.");
    } finally {
      setDocLoading(null);
    }
  };

  const handleDocReview = async (
    caseId: string,
    docId: string,
    status: "reviewed" | "needs_replacement",
  ) => {
    const note = correctionNote[docId]?.trim();
    if (status === "needs_replacement" && !note) {
      setError("A correction note is required when requesting a replacement.");
      return;
    }
    setDocActionLoading(docId);
    try {
      await reviewDocument(caseId, docId, status, note);
      // Refresh docs for this case
      const updated = await listCaseDocuments(caseId);
      setCaseDocs((prev) => ({ ...prev, [caseId]: updated }));
      setCorrectionNote((prev) => { const n = { ...prev }; delete n[docId]; return n; });
      setActionMsg(`Document ${status === "reviewed" ? "approved" : "correction requested"}.`);
      setTimeout(() => setActionMsg(null), 3000);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Document review failed.");
    } finally {
      setDocActionLoading(null);
    }
  };

  // ── case actions ──────────────────────────────────────────────────────────
  const handleCaseAction = async (caseId: string, newStatus: string) => {
    setCaseLoading(caseId);
    const notes = staffNotesInput[caseId] ?? "";
    try {
      const updated = await updateCaseStatus(caseId, newStatus, notes || undefined);
      setPendingCases((prev) =>
        prev
          .map((c) => (c.id === updated.id ? updated : c))
          .filter((c) => ["submitted", "in_review"].includes(c.status))
      );
      setStaffNotesInput((prev) => { const n = { ...prev }; delete n[caseId]; return n; });
      setActionMsg(`Case ${caseId.slice(0, 8)}… → ${newStatus.replace("_", " ")}`);
      setTimeout(() => setActionMsg(null), 3000);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Action failed.");
    } finally {
      setCaseLoading(null);
    }
  };

  // ── queue actions ─────────────────────────────────────────────────────────
  const handleQueueAction = async (entryId: string, verb: string, label: string) => {
    try {
      await queueAction(entryId, verb);
      setActionMsg(`${label} successful.`);
      setTimeout(() => setActionMsg(null), 3000);
      fetchQueue(locationId);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? `${label} failed.`);
    }
  };

  // ── tab class ─────────────────────────────────────────────────────────────
  const tabCls = (t: Tab) =>
    "px-4 py-2 text-sm font-medium border-b-2 transition " +
    (tab === t
      ? "border-internal-600 text-internal-700"
      : "border-transparent text-slate-500 hover:text-slate-700");

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1>Staff Dashboard</h1>
        <span className="text-xs bg-yellow-100 text-yellow-800 rounded-full px-2 py-0.5">
          Synthetic demo data — not real SCDMV
        </span>
      </div>

      {/* Location + period picker */}
      <div className="flex items-end gap-4 flex-wrap">
        <div className="space-y-1">
          <label htmlFor="staff-loc" className="label">Location</label>
          <select
            id="staff-loc"
            className="input w-64"
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} — {l.city}
              </option>
            ))}
          </select>
        </div>
        {tab === "metrics" && (
          <div className="space-y-1">
            <label htmlFor="metric-hours" className="label">Period</label>
            <select
              id="metric-hours"
              className="input"
              value={metricHours}
              onChange={(e) => {
                const h = Number(e.target.value);
                setMetricHours(h);
                if (locationId) fetchMetricsData(locationId, h);
              }}
            >
              <option value={8}>Last 8 h</option>
              <option value={24}>Last 24 h</option>
              <option value={48}>Last 48 h</option>
              <option value={168}>Last 7 days</option>
            </select>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex gap-0">
        <button className={tabCls("cases")} onClick={() => setTab("cases")}>
          📋 Cases ({pendingCases.length})
        </button>
        <button className={tabCls("queue")} onClick={() => setTab("queue")}>
          🔢 Queue ({entries.length})
        </button>
        <button className={tabCls("appointments")} onClick={() => setTab("appointments")}>
          📅 Appointments
        </button>
        <button className={tabCls("metrics")} onClick={() => setTab("metrics")}>
          📊 Metrics
        </button>
      </div>

      {/* Feedback */}
      {error && <p className="text-red-600 text-sm" role="alert">{error}</p>}
      {actionMsg && <p className="text-green-600 text-sm" role="status">{actionMsg}</p>}

      {/* ── CASES TAB ──────────────────────────────────────────────────────── */}
      {tab === "cases" && (
        <div>
          {loading ? (
            <p className="text-slate-400 text-sm animate-pulse">Loading cases…</p>
          ) : pendingCases.length === 0 ? (
            <div className="card text-center py-10 text-slate-400">
              No submitted or in-review cases.
            </div>
          ) : (
            <div className="space-y-4">
        {pendingCases.map((c) => {
          const docs = caseDocs[c.id] ?? [];
          const approvedCount = docs.filter((d) => d.status === "reviewed").length;
          const totalCount = docs.length;
          const isExpanded = expandedCase === c.id;

          return (
          <div key={c.id} className="card space-y-3">
            <div className="flex items-center gap-3 flex-wrap">
              <Link
                to={`/cases/${c.id}`}
                className="font-mono text-sm text-internal-700 underline hover:text-internal-900 focus-visible:ring-2 focus-visible:ring-internal-500"
                title={`Open case review for ${c.id}`}
              >
                {c.id.slice(0, 8)}&hellip;
              </Link>
              <span className={
                "text-xs rounded-full px-2 py-0.5 font-medium " +
                (CASE_CHIP[c.status] ?? "bg-slate-100 text-slate-600")
              }>
                {c.status.replace("_", " ")}
              </span>
              {c.vin && (
                <span className="text-xs text-slate-500">
                  VIN: <span className="font-mono">{c.vin}</span>
                </span>
              )}
              <span className="text-xs text-slate-400">
                {c.created_at
                  ? new Date(c.created_at).toLocaleDateString("en-US", {
                      month: "short", day: "numeric", year: "numeric",
                    })
                  : ""}
              </span>
              <Link
                to={`/cases/${c.id}`}
                className="ml-auto text-xs text-internal-600 underline hover:text-internal-800 focus-visible:ring-2 focus-visible:ring-internal-500"
                aria-label={`Review case ${c.id.slice(0, 8)}`}
              >
                Review case →
              </Link>
            </div>

            {/* Document review sub-panel toggle */}
            <div>
              <button
                type="button"
                className="text-xs text-internal-600 underline focus:outline-none focus-visible:ring-2"
                onClick={() => toggleDocs(c.id)}
                aria-expanded={isExpanded}
                aria-controls={`docs-panel-${c.id}`}
              >
                {isExpanded ? "▲ Hide documents" : "▼ Review documents"}
                {totalCount > 0 && (
                  <span className="ml-1 text-slate-500">
                    ({approvedCount}/{totalCount} approved)
                  </span>
                )}
              </button>

              {isExpanded && (
                <div
                  id={`docs-panel-${c.id}`}
                  className="mt-2 space-y-2 border-t border-slate-100 pt-2"
                >
                  <p className="text-xs text-slate-400 italic">
                    "Approved" here means accepted for this demonstration workflow only —
                    not a verification of authenticity or legal validity.
                  </p>
                  {docLoading === c.id ? (
                    <p className="text-xs text-slate-400 animate-pulse">Loading documents…</p>
                  ) : docs.length === 0 ? (
                    <p className="text-xs text-slate-400">No documents uploaded for this case.</p>
                  ) : (
                    <ul className="space-y-2">
                      {docs.map((doc) => (
                        <li key={doc.id} className="rounded border border-slate-200 bg-slate-50 p-2 space-y-1 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium truncate max-w-xs">{doc.original_filename}</span>
                            <span className={
                              "rounded-full px-2 py-0.5 font-medium " + (
                                doc.status === "reviewed" ? "bg-green-100 text-green-700" :
                                doc.status === "needs_replacement" ? "bg-amber-100 text-amber-700" :
                                "bg-slate-100 text-slate-600"
                              )
                            }>
                              {doc.status === "reviewed" ? "✓ Approved" :
                               doc.status === "needs_replacement" ? "⚠ Correction requested" :
                               "⏳ Pending review"}
                            </span>
                            {doc.reviewed_at && (
                              <span className="text-slate-400">
                                {new Date(doc.reviewed_at).toLocaleString()}
                              </span>
                            )}
                          </div>
                          {doc.staff_notes && (
                            <p className="text-slate-500 italic">Note: {doc.staff_notes}</p>
                          )}
                          {/* Review controls */}
                          <div className="flex gap-2 items-end flex-wrap pt-1">
                            {doc.status !== "reviewed" && (
                              <button
                                type="button"
                                disabled={docActionLoading === doc.id}
                                className="btn-primary text-xs py-0.5"
                                onClick={() => handleDocReview(c.id, doc.id, "reviewed")}
                              >
                                {docActionLoading === doc.id ? "…" : "✓ Approve"}
                              </button>
                            )}
                            {doc.status !== "needs_replacement" && (
                              <div className="flex gap-1 items-center flex-1 min-w-0">
                                <input
                                  type="text"
                                  className="input text-xs py-0.5 flex-1 min-w-0"
                                  placeholder="Correction note (required)"
                                  value={correctionNote[doc.id] ?? ""}
                                  onChange={(e) =>
                                    setCorrectionNote((prev) => ({ ...prev, [doc.id]: e.target.value }))
                                  }
                                  aria-label={`Correction note for ${doc.original_filename}`}
                                />
                                <button
                                  type="button"
                                  disabled={docActionLoading === doc.id}
                                  className="btn-secondary text-xs py-0.5 flex-shrink-0"
                                  onClick={() => handleDocReview(c.id, doc.id, "needs_replacement")}
                                >
                                  {docActionLoading === doc.id ? "…" : "⚠ Request correction"}
                                </button>
                              </div>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="label text-xs" htmlFor={`notes-${c.id}`}>
                Staff notes (sent to customer on rejection)
              </label>
              <input
                id={`notes-${c.id}`}
                className="input text-sm mt-1"
                placeholder="e.g. Missing lien release — please upload and resubmit"
                value={staffNotesInput[c.id] ?? ""}
                onChange={(e) =>
                  setStaffNotesInput((prev) => ({ ...prev, [c.id]: e.target.value }))
                }
              />
            </div>
            <div className="flex gap-2 flex-wrap">
              {c.status === "submitted" && (
                <button
                  onClick={() => handleCaseAction(c.id, "in_review")}
                  disabled={caseLoading === c.id}
                  className="btn-secondary text-xs"
                >
                  {caseLoading === c.id ? "…" : "🔍 Start Review"}
                </button>
              )}
              {c.status === "in_review" && (
                <>
                  <button
                    onClick={() => handleCaseAction(c.id, "approved")}
                    disabled={caseLoading === c.id}
                    className="btn-primary text-xs"
                    title="All documents must be individually approved or waived before case approval"
                  >
                    {caseLoading === c.id ? "…" : "✓ Approve Case"}
                  </button>
                  <button
                    onClick={() => handleCaseAction(c.id, "rejected")}
                    disabled={caseLoading === c.id}
                    className="btn-secondary text-xs"
                  >
                    {caseLoading === c.id ? "…" : "✗ Return to Customer"}
                  </button>
                </>
              )}
            </div>
          </div>
          );
        })}
        <p className="text-xs text-slate-400 italic">
          Simulated review flow — not an official SCDMV process.
        </p>
            </div>
          )}
        </div>
      )}

      {/* ── QUEUE TAB ──────────────────────────────────────────────────────── */}
      {tab === "queue" && (
        <div>
          {entries.length === 0 ? (
            <p className="text-slate-500 text-sm">No active queue entries for this location.</p>
          ) : (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm" aria-label="Queue entries">
                <thead>
                  <tr className="text-left border-b border-slate-200 text-xs text-slate-500">
                    <th className="pb-2 pr-3 font-medium">Case</th>
                    <th className="pb-2 pr-3 font-medium">Status</th>
                    <th className="pb-2 pr-3 font-medium">Type</th>
                    <th className="pb-2 pr-3 font-medium">Checked In</th>
                    <th className="pb-2 pr-3 font-medium">Wait</th>
                    <th className="pb-2 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr
                      key={e.id}
                      className={
                        "border-b border-slate-100 last:border-0 " +
                        (e.flagged ? "bg-red-50" : "")
                      }
                    >
                      <td className="py-2 pr-3 font-mono text-xs">
                        {e.case_id.slice(0, 8)}…
                        {e.flagged && (
                          <span className="ml-1 text-red-600" title="Document issue flagged">🚩</span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        <span className={
                          "text-xs rounded-full px-2 py-0.5 font-medium " +
                          (QUEUE_CHIP[e.status] ?? "bg-slate-100 text-slate-600")
                        }>
                          {e.status.replace("_", " ")}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-xs">{e.is_walk_in ? "Walk-in" : "Appt."}</td>
                      <td className="py-2 pr-3 text-xs text-slate-500">{fmtTime(e.checked_in_at)}</td>
                      <td className="py-2 pr-3 text-xs text-slate-500">{fmtMins(e.wait_minutes)}</td>
                      <td className="py-2">
                        <div className="flex gap-1 flex-wrap">
                          {e.status === "waiting" && (
                            <button
                              onClick={() => handleQueueAction(e.id, "call", "Call")}
                              className="btn-primary text-xs"
                            >
                              Call
                            </button>
                          )}
                          {(e.status === "called" || e.status === "waiting") && (
                            <button
                              onClick={() => handleQueueAction(e.id, "start", "Start")}
                              className="btn-secondary text-xs"
                            >
                              Start
                            </button>
                          )}
                          {(e.status === "called" || e.status === "in_service") && (
                            <button
                              onClick={() => handleQueueAction(e.id, "complete", "Complete")}
                              className="btn-primary text-xs"
                            >
                              Complete
                            </button>
                          )}
                          {(e.status === "waiting" || e.status === "called" || e.status === "in_service") && (
                            <button
                              onClick={() => handleQueueAction(e.id, "flag", "Flag")}
                              className="btn-secondary text-xs"
                              title="Flag document issue"
                            >
                              🚩
                            </button>
                          )}
                          {(e.status === "waiting" || e.status === "called") && (
                            <button
                              onClick={() => handleQueueAction(e.id, "no_show", "No-show")}
                              className="btn-secondary text-xs"
                            >
                              ✗ No-show
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-slate-400 mt-3">
                Auto-refreshes every 10 s. Simulated demo data.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── APPOINTMENTS TAB ───────────────────────────────────────────────── */}
      {tab === "appointments" && (
        <div>
          {loading ? (
            <p className="text-slate-400 text-sm animate-pulse">Loading appointments…</p>
          ) : appointments.length === 0 ? (
            <p className="text-slate-500 text-sm">No appointments today at this location.</p>
          ) : (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm" aria-label="Today's appointments">
                <thead>
                  <tr className="text-left border-b border-slate-200 text-xs text-slate-500">
                    <th className="pb-2 pr-3 font-medium">Code</th>
                    <th className="pb-2 pr-3 font-medium">Case</th>
                    <th className="pb-2 pr-3 font-medium">Time</th>
                    <th className="pb-2 pr-3 font-medium">Status</th>
                    <th className="pb-2 font-medium">Checked In</th>
                  </tr>
                </thead>
                <tbody>
                  {appointments.map((a) => (
                    <tr key={a.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-mono text-xs text-internal-700">
                        {a.confirmation_code}
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs">{a.case_id.slice(0, 8)}…</td>
                      <td className="py-2 pr-3 text-xs">{fmtTime(a.start_time)}</td>
                      <td className="py-2 pr-3">
                        <span className="text-xs rounded-full px-2 py-0.5 bg-blue-100 text-blue-700 font-medium">
                          {a.status}
                        </span>
                      </td>
                      <td className="py-2">
                        {a.is_checked_in ? (
                          <span className="text-xs text-green-600 font-medium">✓ In queue</span>
                        ) : (
                          <span className="text-xs text-slate-400">Pending</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── METRICS TAB ────────────────────────────────────────────────────── */}
      {tab === "metrics" && (
        <div>
          {loading ? (
            <p className="text-slate-400 text-sm animate-pulse">Loading metrics…</p>
          ) : metrics ? (
            <div className="space-y-5">
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {[
                  { label: "Completed", value: metrics.total_completed, color: "text-green-700" },
                  { label: "No-shows",  value: metrics.total_no_shows,  color: "text-red-600" },
                  { label: "Doc delays", value: metrics.total_doc_delays, color: "text-orange-600" },
                  { label: "Median wait", value: fmtMins(metrics.median_wait_minutes), color: "text-internal-700" },
                ].map((kpi) => (
                  <div key={kpi.label} className="card bg-slate-50 text-center">
                    <dt className="text-xs text-slate-500">{kpi.label}</dt>
                    <dd className={"text-2xl font-bold " + kpi.color}>{kpi.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                {[
                  { label: "P50 wait",    v: metrics.median_wait_minutes },
                  { label: "P90 wait",    v: metrics.p90_wait_minutes },
                  { label: "P50 service", v: metrics.median_service_minutes },
                  { label: "P90 service", v: metrics.p90_service_minutes },
                ].map((row) => (
                  <div key={row.label} className="card bg-slate-50">
                    <p className="text-slate-500">{row.label}</p>
                    <p className="font-semibold text-sm">{fmtMins(row.v)}</p>
                  </div>
                ))}
              </div>
              <div className="card">
                <HourChart data={metrics.completions_by_hour} />
              </div>
              <p className="text-xs text-slate-400 italic">{metrics.disclaimer}</p>
            </div>
          ) : (
            <button
              className="btn-secondary text-sm"
              onClick={() => fetchMetricsData(locationId, metricHours)}
            >
              Load Metrics
            </button>
          )}
        </div>
      )}
    </div>
  );
}
