import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  getCase,
  listDocuments,
  updateCaseStatus,
  reviewDocument,
  fetchDocumentBlob,
  fetchFormPdfBlob,
} from "../api/dmv";
import type { CaseResponse, DocumentRecord } from "../types/api";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CASE_STATUS_CHIP: Record<string, string> = {
  draft:     "bg-gray-100 text-gray-600",
  submitted: "bg-blue-100 text-blue-700",
  in_review: "bg-yellow-100 text-yellow-800",
  approved:  "bg-green-100 text-green-700",
  rejected:  "bg-red-100 text-red-700",
  completed: "bg-purple-100 text-purple-700",
};

const DOC_STATUS_CHIP: Record<string, string> = {
  uploaded_pending:  "bg-blue-50 text-blue-700",
  reviewed:          "bg-green-100 text-green-700",
  needs_replacement: "bg-orange-100 text-orange-700",
};

/** MIME types that can be rendered inline in the browser. */
const INLINE_PREVIEW_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtDatetime(iso: string | null): string {
  if (!iso) return "Not recorded";
  return new Date(iso).toLocaleString("en-US", {
    month:        "short",
    day:          "numeric",
    year:         "numeric",
    hour:         "numeric",
    minute:       "2-digit",
    timeZoneName: "short",
  });
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Create an object URL from a Blob and return it, plus a cleanup function. */
function blobToObjectUrl(blob: Blob): [string, () => void] {
  const url = URL.createObjectURL(blob);
  return [url, () => URL.revokeObjectURL(url)];
}

/** Trigger a file download in the browser using a temporary <a> element. */
function triggerDownload(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ---------------------------------------------------------------------------
// Sub-component: inline preview panel
// ---------------------------------------------------------------------------

interface PreviewPanelProps {
  objectUrl: string | null;
  mimeType: string;
  filename: string;
  loading: boolean;
  error: string | null;
}

function PreviewPanel({ objectUrl, mimeType, filename, loading, error }: PreviewPanelProps) {
  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 bg-gray-50 rounded border border-gray-200">
        <p className="text-sm text-gray-400 animate-pulse">Loading file…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-32 bg-red-50 rounded border border-red-200">
        <p className="text-sm text-red-600" role="alert">{error}</p>
      </div>
    );
  }

  if (!objectUrl) return null;

  if (mimeType === "application/pdf") {
    return (
      <iframe
        src={objectUrl}
        title={filename}
        className="w-full rounded border border-gray-200"
        style={{ height: "600px" }}
        aria-label={`PDF preview: ${filename}`}
        // Sandboxed: allow-same-origin lets the PDF plugin render;
        // allow-scripts is intentionally omitted so uploaded HTML content
        // cannot execute if the browser falls through to HTML rendering.
        sandbox="allow-same-origin allow-forms"
      />
    );
  }

  if (mimeType.startsWith("image/")) {
    return (
      <div className="rounded border border-gray-200 overflow-auto bg-gray-50 p-2">
        <img
          src={objectUrl}
          alt={`Document: ${filename}`}
          className="max-w-full h-auto mx-auto block"
          style={{ maxHeight: "600px", objectFit: "contain" }}
        />
      </div>
    );
  }

  // Unsupported MIME type — provide a download fallback
  return (
    <div className="rounded border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600 space-y-2">
      <p>
        <span className="font-medium">Cannot preview this file type</span> ({mimeType}).
      </p>
      <p className="text-xs text-gray-500">
        Use the Download button above to open the file in an appropriate application.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: application form PDF section
// ---------------------------------------------------------------------------

interface FormPdfSectionProps {
  caseId: string;
}

function FormPdfSection({ caseId }: FormPdfSectionProps) {
  const [formObjectUrl, setFormObjectUrl] = useState<string | null>(null);
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // Load the form PDF on mount
  useEffect(() => {
    setFormLoading(true);
    setFormError(null);

    fetchFormPdfBlob(caseId)
      .then((blob) => {
        // Revoke any previous URL
        if (cleanupRef.current) cleanupRef.current();
        const [url, cleanup] = blobToObjectUrl(blob);
        cleanupRef.current = cleanup;
        setFormObjectUrl(url);
      })
      .catch((e) => {
        const status = e.response?.status;
        if (status === 403) {
          setFormError("Access denied. You are not authorized to view this form.");
        } else if (status === 404) {
          setFormError("Application form not found.");
        } else {
          setFormError("Failed to load application form.");
        }
      })
      .finally(() => setFormLoading(false));

    return () => {
      if (cleanupRef.current) cleanupRef.current();
    };
  }, [caseId]);

  const handleDownload = () => {
    if (!formObjectUrl) return;
    triggerDownload(formObjectUrl, `application-form-${caseId.slice(0, 8)}.pdf`);
  };

  const handleOpenInTab = () => {
    if (!formObjectUrl) return;
    window.open(formObjectUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="text-base font-medium">Application form</h2>
        {formObjectUrl && (
          <div className="flex gap-2">
            <button
              onClick={handleOpenInTab}
              className="btn-secondary text-xs"
              aria-label="Open application form in new tab"
            >
              ↗ Open in new tab
            </button>
            <button
              onClick={handleDownload}
              className="btn-secondary text-xs"
              aria-label="Download application form"
            >
              ↓ Download
            </button>
          </div>
        )}
      </div>

      {/* Submission-snapshot caveat — honest limitation, no "draft" language */}
      <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
        This shows the application data as last saved by the customer. No separate
        snapshot is stored at submission time — if the customer edited and resubmitted,
        this reflects their latest submission.
        <span className="ml-1 font-medium">
          Labelled as a simulated preparation aid — not an official SCDMV filing.
        </span>
      </p>

      <PreviewPanel
        objectUrl={formObjectUrl}
        mimeType="application/pdf"
        filename={`application-form-${caseId.slice(0, 8)}.pdf`}
        loading={formLoading}
        error={formError}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function StaffCaseReviewPage() {
  const { caseId } = useParams<{ caseId: string }>();

  const [caseData, setCaseData]   = useState<CaseResponse | null>(null);
  const [docs, setDocs]           = useState<DocumentRecord[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  // Per-document note inputs for "needs_replacement" decisions
  const [noteInputs, setNoteInputs] = useState<Record<string, string>>({});
  const [docActionLoading, setDocActionLoading] = useState<string | null>(null);

  // Whole-case status action
  const [staffNotesInput, setStaffNotesInput] = useState("");
  const [caseActionLoading, setCaseActionLoading] = useState(false);

  // ── Document viewer state ────────────────────────────────────────────────
  const [selectedDocId, setSelectedDocId]       = useState<string | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime]           = useState("");
  const [previewFilename, setPreviewFilename]   = useState("");
  const [previewLoading, setPreviewLoading]     = useState(false);
  const [previewError, setPreviewError]         = useState<string | null>(null);
  // Track cleanup for the current preview blob URL
  const previewCleanupRef = useRef<(() => void) | null>(null);

  // ── Load case + documents ────────────────────────────────────────────────
  useEffect(() => {
    if (!caseId) return;
    setLoading(true);
    Promise.all([getCase(caseId), listDocuments(caseId)])
      .then(([c, d]) => {
        setCaseData(c);
        setDocs(d);
        setError(null);
      })
      .catch((e) => setError(e.response?.data?.detail ?? "Failed to load case."))
      .finally(() => setLoading(false));
  }, [caseId]);

  // Revoke preview URL when component unmounts
  useEffect(() => () => { if (previewCleanupRef.current) previewCleanupRef.current(); }, []);

  // ── Helpers ──────────────────────────────────────────────────────────────
  const flash = (msg: string) => {
    setActionMsg(msg);
    setTimeout(() => setActionMsg(null), 3500);
  };

  // ── Viewer ───────────────────────────────────────────────────────────────
  const handleViewDoc = async (doc: DocumentRecord) => {
    if (!caseId) return;

    // Revoke previous preview URL
    if (previewCleanupRef.current) {
      previewCleanupRef.current();
      previewCleanupRef.current = null;
    }
    setPreviewObjectUrl(null);
    setPreviewError(null);
    setSelectedDocId(doc.id);
    setPreviewMime(doc.mime_type);
    setPreviewFilename(doc.original_filename);
    setPreviewLoading(true);

    try {
      const blob = await fetchDocumentBlob(caseId, doc.id);
      const [url, cleanup] = blobToObjectUrl(blob);
      previewCleanupRef.current = cleanup;
      setPreviewObjectUrl(url);
    } catch (e: any) {
      const status = e.response?.status;
      if (status === 403) {
        setPreviewError("Access denied.");
      } else if (status === 404) {
        setPreviewError("File not found in storage.");
      } else {
        setPreviewError("Failed to load file.");
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDocDownload = async (doc: DocumentRecord) => {
    if (!caseId) return;
    try {
      const blob = await fetchDocumentBlob(caseId, doc.id, true);
      const [url, cleanup] = blobToObjectUrl(blob);
      triggerDownload(url, doc.original_filename);
      // Clean up after a short delay so the download can start
      setTimeout(cleanup, 10_000);
    } catch {
      setError("Download failed.");
    }
  };

  const handleDocOpenTab = async (doc: DocumentRecord) => {
    if (!caseId) return;
    try {
      const blob = await fetchDocumentBlob(caseId, doc.id);
      const [url, cleanup] = blobToObjectUrl(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(cleanup, 10_000);
    } catch {
      setError("Could not open file.");
    }
  };

  // ── Document review ───────────────────────────────────────────────────────
  const handleDocReview = async (
    docId: string,
    status: "reviewed" | "needs_replacement",
  ) => {
    if (!caseId) return;
    const note = noteInputs[docId];
    if (status === "needs_replacement" && !note?.trim()) {
      setError("A note explaining the required correction is required.");
      return;
    }
    setDocActionLoading(docId);
    setError(null);
    try {
      await reviewDocument(caseId, docId, status, note || undefined);
      const updated = await listDocuments(caseId);
      setDocs(updated);
      setNoteInputs((prev) => { const n = { ...prev }; delete n[docId]; return n; });
      flash(status === "reviewed" ? "Document approved." : "Correction requested.");
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Document review failed.");
    } finally {
      setDocActionLoading(null);
    }
  };

  // ── Case-level actions ────────────────────────────────────────────────────
  const handleCaseAction = async (newStatus: string) => {
    if (!caseId) return;
    setCaseActionLoading(true);
    setError(null);
    try {
      const updated = await updateCaseStatus(caseId, newStatus, staffNotesInput || undefined);
      setCaseData(updated);
      setStaffNotesInput("");
      flash(`Case moved to ${newStatus.replace("_", " ")}.`);
    } catch (e: any) {
      const detail = e.response?.data?.detail;
      if (detail && typeof detail === "object" && detail.message) {
        const labels: string[] = (detail.blocking_documents ?? []).map(
          (b: { label: string }) => b.label,
        );
        setError(
          `${detail.message}${labels.length ? ` Blocked by: ${labels.join(", ")}.` : ""}`,
        );
      } else {
        setError(typeof detail === "string" ? detail : "Action failed.");
      }
    } finally {
      setCaseActionLoading(false);
    }
  };

  // ── Early returns ─────────────────────────────────────────────────────────
  if (loading) {
    return <p className="text-gray-400 text-sm animate-pulse">Loading case…</p>;
  }

  if (!caseData) {
    return (
      <div className="space-y-3">
        {error && <p className="text-red-600 text-sm" role="alert">{error}</p>}
        <Link to="/staff" className="text-sm text-brand-600 hover:underline">
          &larr; Back to Staff Dashboard
        </Link>
      </div>
    );
  }

  const canStartReview = caseData.status === "submitted";
  const canDecide      = caseData.status === "in_review";
  const canReopen      = caseData.status === "rejected";
  const selectedDoc    = docs.find((d) => d.id === selectedDocId) ?? null;

  return (
    <div className="space-y-6">

      {/* ── Breadcrumb ──────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 text-sm text-gray-500">
        <Link to="/staff" className="text-brand-600 hover:underline">
          Staff Dashboard
        </Link>
        <span>/</span>
        <span className="font-mono">{caseData.id.slice(0, 8)}&hellip;</span>
      </div>

      {/* ── Title row ───────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-lg font-semibold">
          Case Review&ensp;
          <span className="font-mono text-base font-normal text-gray-500">
            {caseData.id.slice(0, 8)}&hellip;
          </span>
        </h1>
        <span
          className={
            "text-xs rounded-full px-2 py-0.5 font-medium " +
            (CASE_STATUS_CHIP[caseData.status] ?? "bg-gray-100 text-gray-600")
          }
        >
          {caseData.status.replace("_", " ")}
        </span>
      </div>

      {/* ── Global feedback ─────────────────────────────────────────────── */}
      {error     && <p className="text-red-600 text-sm"   role="alert">{error}</p>}
      {actionMsg && <p className="text-green-600 text-sm" role="status">{actionMsg}</p>}

      {/* ── Case metadata ───────────────────────────────────────────────── */}
      <div className="card space-y-2 text-sm">
        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-2">
          <div>
            <dt className="text-xs text-gray-500">Case ID</dt>
            <dd className="font-mono text-xs">{caseData.id}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-500">Original submission</dt>
            <dd
              className={caseData.submitted_at ? "" : "text-gray-400 italic"}
              data-testid="submitted-at"
            >
              {fmtDatetime(caseData.submitted_at)}
            </dd>
          </div>
          {caseData.vin && (
            <div>
              <dt className="text-xs text-gray-500">VIN</dt>
              <dd className="font-mono">{caseData.vin}</dd>
            </div>
          )}
        </dl>
        {caseData.staff_notes && (
          <div className="mt-2 rounded bg-yellow-50 border border-yellow-200 px-3 py-2 text-xs text-yellow-900">
            <span className="font-semibold">Prior staff notes: </span>
            {caseData.staff_notes}
          </div>
        )}
      </div>

      {/* ── Application form ────────────────────────────────────────────── */}
      {caseId && <FormPdfSection caseId={caseId} />}

      {/* ── Supporting documents ────────────────────────────────────────── */}
      <div className="card space-y-4">
        <h2 className="text-base font-medium">Supporting documents ({docs.length})</h2>
        {docs.length === 0 ? (
          <p className="text-gray-400 text-sm">No documents uploaded for this case.</p>
        ) : (
          <div className="space-y-2">
            {/* Document list */}
            <ul className="space-y-2" aria-label="Submitted documents">
              {docs.map((doc) => {
                const isSelected = doc.id === selectedDocId;
                const canPreview = INLINE_PREVIEW_TYPES.has(doc.mime_type);
                return (
                  <li
                    key={doc.id}
                    className={
                      "border rounded-md p-3 space-y-2 transition " +
                      (isSelected
                        ? "border-brand-400 bg-brand-50"
                        : "border-gray-200 hover:border-gray-300")
                    }
                  >
                    {/* Doc header row */}
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm font-medium truncate">{doc.original_filename}</p>
                        <p className="text-xs text-gray-500">
                          {doc.mime_type} &middot; {fmtBytes(doc.size_bytes)}
                          {doc.created_at
                            ? " · Uploaded " + new Date(doc.created_at).toLocaleDateString("en-US", {
                                month: "short", day: "numeric", year: "numeric",
                              })
                            : ""}
                        </p>
                        {doc.staff_notes && (
                          <p className="text-xs text-orange-700 italic mt-0.5">
                            Correction note: {doc.staff_notes}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0 flex-wrap">
                        <span
                          className={
                            "text-xs rounded-full px-2 py-0.5 font-medium " +
                            (DOC_STATUS_CHIP[doc.status] ?? "bg-gray-100 text-gray-600")
                          }
                        >
                          {doc.status.replace("_", " ")}
                        </span>
                        <button
                          onClick={() => handleViewDoc(doc)}
                          className={
                            "text-xs " + (isSelected ? "btn-primary" : "btn-secondary")
                          }
                          aria-label={`View ${doc.original_filename}`}
                          aria-pressed={isSelected}
                          data-testid={`view-btn-${doc.id}`}
                        >
                          {isSelected ? "Viewing" : "View"}
                        </button>
                        {canPreview && (
                          <button
                            onClick={() => handleDocOpenTab(doc)}
                            className="btn-secondary text-xs"
                            aria-label={`Open ${doc.original_filename} in new tab`}
                          >
                            ↗ New tab
                          </button>
                        )}
                        <button
                          onClick={() => handleDocDownload(doc)}
                          className="btn-secondary text-xs"
                          aria-label={`Download ${doc.original_filename}`}
                        >
                          ↓ Download
                        </button>
                      </div>
                    </div>

                    {/* Per-document review controls — only when case is in_review */}
                    {canDecide && doc.status !== "reviewed" && (
                      <div className="space-y-2 pt-1 border-t border-gray-100">
                        <input
                          className="input text-xs"
                          placeholder="Correction note for customer (required when requesting replacement)"
                          value={noteInputs[doc.id] ?? ""}
                          onChange={(e) =>
                            setNoteInputs((prev) => ({ ...prev, [doc.id]: e.target.value }))
                          }
                          aria-label={`Correction note for ${doc.original_filename}`}
                        />
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleDocReview(doc.id, "reviewed")}
                            disabled={docActionLoading === doc.id}
                            className="btn-primary text-xs"
                            data-testid={`approve-btn-${doc.id}`}
                          >
                            {docActionLoading === doc.id ? "…" : "✓ Approve"}
                          </button>
                          <button
                            onClick={() => handleDocReview(doc.id, "needs_replacement")}
                            disabled={docActionLoading === doc.id}
                            className="btn-secondary text-xs"
                            data-testid={`correction-btn-${doc.id}`}
                          >
                            {docActionLoading === doc.id ? "…" : "↩ Request correction"}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            {/* Inline preview panel — rendered below the list when a doc is selected */}
            {selectedDocId && (
              <div className="mt-3 space-y-2" data-testid="preview-panel">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-gray-700">
                    Preview: <span className="font-mono text-xs text-gray-500">{previewFilename}</span>
                  </p>
                  <button
                    onClick={() => {
                      if (previewCleanupRef.current) previewCleanupRef.current();
                      previewCleanupRef.current = null;
                      setPreviewObjectUrl(null);
                      setPreviewError(null);
                      setSelectedDocId(null);
                    }}
                    className="text-xs text-gray-400 hover:text-gray-600"
                    aria-label="Close preview"
                  >
                    ✕ Close
                  </button>
                </div>
                <PreviewPanel
                  objectUrl={previewObjectUrl}
                  mimeType={previewMime}
                  filename={previewFilename}
                  loading={previewLoading}
                  error={previewError}
                />

                {/* Review controls for selected doc when case is in_review */}
                {canDecide && selectedDoc && selectedDoc.status !== "reviewed" && (
                  <div className="mt-2 p-3 rounded bg-gray-50 border border-gray-200 space-y-2">
                    <p className="text-xs font-medium text-gray-600">Review decision for selected document</p>
                    <input
                      className="input text-xs"
                      placeholder="Correction note (required when requesting replacement)"
                      value={noteInputs[selectedDocId] ?? ""}
                      onChange={(e) =>
                        setNoteInputs((prev) => ({ ...prev, [selectedDocId]: e.target.value }))
                      }
                      aria-label="Correction note for selected document"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleDocReview(selectedDocId, "reviewed")}
                        disabled={docActionLoading === selectedDocId}
                        className="btn-primary text-xs"
                      >
                        {docActionLoading === selectedDocId ? "…" : "✓ Approve"}
                      </button>
                      <button
                        onClick={() => handleDocReview(selectedDocId, "needs_replacement")}
                        disabled={docActionLoading === selectedDocId}
                        className="btn-secondary text-xs"
                      >
                        {docActionLoading === selectedDocId ? "…" : "↩ Request correction"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Case decision ───────────────────────────────────────────────── */}
      {(canStartReview || canDecide || canReopen) && (
        <div className="card space-y-3">
          <h2 className="text-base font-medium">Case decision</h2>
          <div className="space-y-1">
            <label className="label text-xs" htmlFor="case-staff-notes">
              Staff notes (optional — required when returning to customer)
            </label>
            <input
              id="case-staff-notes"
              className="input text-sm"
              placeholder="e.g. Missing lien release"
              value={staffNotesInput}
              onChange={(e) => setStaffNotesInput(e.target.value)}
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            {canStartReview && (
              <button
                onClick={() => handleCaseAction("in_review")}
                disabled={caseActionLoading}
                className="btn-secondary text-xs"
              >
                {caseActionLoading ? "…" : "🔍 Start Review"}
              </button>
            )}
            {canDecide && (
              <>
                <button
                  onClick={() => handleCaseAction("approved")}
                  disabled={caseActionLoading}
                  className="btn-primary text-xs"
                >
                  {caseActionLoading ? "…" : "✓ Approve case"}
                </button>
                <button
                  onClick={() => handleCaseAction("rejected")}
                  disabled={caseActionLoading}
                  className="btn-secondary text-xs"
                >
                  {caseActionLoading ? "…" : "✗ Return to customer"}
                </button>
              </>
            )}
            {canReopen && (
              <button
                onClick={() => handleCaseAction("in_review")}
                disabled={caseActionLoading}
                className="btn-secondary text-xs"
              >
                {caseActionLoading ? "…" : "↩ Re-open for review"}
              </button>
            )}
          </div>
          <p className="text-xs text-gray-400 italic">
            Simulated review flow — not an official SCDMV process.
          </p>
        </div>
      )}
    </div>
  );
}
