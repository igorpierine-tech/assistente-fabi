"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import styles from "./BookingRequestsPanel.module.css";
import { apiFetch } from "@/lib/api";

type RecurrenceMode = "daily" | "weekly" | "monthly";

interface BookingRequest {
  id: string;
  session_type_name: string;
  client_name: string;
  client_email: string;
  client_phone: string | null;
  client_notes: string | null;
  requested_start: string;
  requested_end: string;
  status: "pending" | "confirmed" | "rejected" | "canceled";
  responded_reason: string | null;
  created_at: string;
  recurrence_mode: RecurrenceMode | null;
  recurrence_count: number | null;
  recurrence_group_id: string | null;
}

interface ConfirmResult {
  ok: boolean;
  recurring: boolean;
  recurrenceMode: RecurrenceMode | null;
  dates: Array<{ start: string; end: string; googleEventId: string | null }>;
}

interface PublicUrl {
  slug: string;
  url: string;
}

type Tab = "pending" | "confirmed";

const MODE_LABELS: Record<RecurrenceMode, string> = {
  daily: "Diária",
  weekly: "Semanal",
  monthly: "Mensal",
};

function formatWhen(iso: string, tz: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  }).format(new Date(iso));
}

function formatDateShort(iso: string, tz: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  }).format(new Date(iso));
}

export function BookingRequestsPanel() {
  const [tab, setTab] = useState<Tab>("pending");
  const [requests, setRequests] = useState<BookingRequest[]>([]);
  const [timezone, setTimezone] = useState<string>("America/Cuiaba");
  const [publicUrl, setPublicUrl] = useState<PublicUrl | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [recurring, setRecurring] = useState(false);
  const [recurrenceMode, setRecurrenceMode] = useState<RecurrenceMode>("weekly");
  const [recurrenceCount, setRecurrenceCount] = useState(4);
  const [confirmResult, setConfirmResult] = useState<ConfirmResult | null>(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [reqRes, setRes, urlRes] = await Promise.all([
        apiFetch("/booking/requests"),
        apiFetch("/booking/settings"),
        apiFetch("/booking/public-url"),
      ]);
      if (!reqRes.ok || !setRes.ok || !urlRes.ok) {
        throw new Error("load");
      }
      setRequests(await reqRes.json());
      const settings = await setRes.json();
      setTimezone(settings.timezone || "America/Cuiaba");
      setPublicUrl(await urlRes.json());
      setError(null);
    } catch {
      setError("Não foi possível carregar. Verifique se você está logado.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const filtered = useMemo(() => {
    if (tab === "pending") return requests.filter((r) => r.status === "pending");
    return requests.filter(
      (r) => r.status === "confirmed" || r.status === "rejected" || r.status === "canceled"
    );
  }, [requests, tab]);

  function openConfirmDialog(id: string) {
    setConfirmingId(id);
    setRecurring(false);
    setRecurrenceMode("weekly");
    setRecurrenceCount(4);
    setConfirmResult(null);
  }

  function closeConfirmDialog() {
    setConfirmingId(null);
    setConfirmResult(null);
  }

  async function handleConfirm() {
    if (!confirmingId) return;
    setBusyId(confirmingId);
    try {
      const res = await apiFetch(`/booking/requests/${confirmingId}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recurring,
          recurrenceMode: recurring ? recurrenceMode : undefined,
          recurrenceCount: recurring ? recurrenceCount : undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "Falha ao confirmar");
      } else {
        const result: ConfirmResult = await res.json();
        if (result.recurring && result.dates.length > 1) {
          setConfirmResult(result);
        } else {
          closeConfirmDialog();
        }
        await fetchAll();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(id: string) {
    const reason = prompt("Motivo para o cliente (opcional):", "") ?? undefined;
    setBusyId(id);
    try {
      const res = await apiFetch(`/booking/requests/${id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "Falha ao recusar");
      } else {
        await fetchAll();
      }
    } finally {
      setBusyId(null);
    }
  }

  function copyLink() {
    if (!publicUrl) return;
    navigator.clipboard.writeText(publicUrl.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <div className={styles.kicker}>Agendamento público</div>
          <h1 className={styles.title}>Solicitações de clientes</h1>
        </div>
        {publicUrl && (
          <div className={styles.linkBox}>
            <div className={styles.linkLabel}>Sua página pública</div>
            <div className={styles.linkRow}>
              <code className={styles.linkText}>{publicUrl.url}</code>
              <button
                type="button"
                className={styles.copyBtn}
                onClick={copyLink}
              >
                {copied ? "Copiado ✓" : "Copiar"}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className={styles.tabs}>
        <button
          type="button"
          onClick={() => setTab("pending")}
          className={`${styles.tab} ${tab === "pending" ? styles.tabActive : ""}`}
        >
          Pendentes
          {pendingCount > 0 && (
            <span className={styles.badge}>{pendingCount}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab("confirmed")}
          className={`${styles.tab} ${tab === "confirmed" ? styles.tabActive : ""}`}
        >
          Histórico
        </button>
      </div>

      {loading && <div className={styles.loading}>Carregando…</div>}
      {error && <div className={styles.error}>{error}</div>}

      {!loading && !error && (
        <div className={styles.list}>
          {filtered.length === 0 && (
            <div className={styles.empty}>
              {tab === "pending"
                ? "Nenhuma solicitação pendente."
                : "Sem histórico ainda."}
            </div>
          )}
          {filtered.map((r) => (
            <div key={r.id} className={styles.card}>
              <div className={styles.cardHead}>
                <div>
                  <div className={styles.cardName}>{r.client_name}</div>
                  <div className={styles.cardMeta}>
                    {r.session_type_name} · {formatWhen(r.requested_start, timezone)}
                    {r.recurrence_mode && (
                      <span className={styles.recurrenceBadge}>
                        {MODE_LABELS[r.recurrence_mode]} ({r.recurrence_count}x)
                      </span>
                    )}
                  </div>
                </div>
                <StatusPill status={r.status} />
              </div>
              <div className={styles.cardBody}>
                <div className={styles.contactRow}>
                  <a href={`mailto:${r.client_email}`}>{r.client_email}</a>
                  {r.client_phone && (
                    <>
                      <span>·</span>
                      <a
                        href={`https://wa.me/${r.client_phone.replace(/\D/g, "")}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {r.client_phone}
                      </a>
                    </>
                  )}
                </div>
                {r.client_notes && (
                  <div className={styles.notes}>{r.client_notes}</div>
                )}
                {r.responded_reason && (
                  <div className={styles.notes}>Motivo: {r.responded_reason}</div>
                )}
              </div>
              {r.status === "pending" && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.rejectBtn}
                    onClick={() => handleReject(r.id)}
                    disabled={busyId === r.id}
                  >
                    Recusar
                  </button>
                  <button
                    type="button"
                    className={styles.confirmBtn}
                    onClick={() => openConfirmDialog(r.id)}
                    disabled={busyId === r.id}
                  >
                    Confirmar e criar evento
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {confirmingId && !confirmResult && (
        <div className={styles.overlay} onClick={closeConfirmDialog}>
          <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
            <h2 className={styles.dialogTitle}>Confirmar agendamento</h2>

            <div className={styles.toggleRow}>
              <label className={styles.toggleLabel}>
                <input
                  type="checkbox"
                  checked={recurring}
                  onChange={(e) => setRecurring(e.target.checked)}
                  className={styles.toggleInput}
                />
                <span className={styles.toggleSwitch} />
                Agendamento recorrente
              </label>
            </div>

            {recurring && (
              <div className={styles.recurrenceOptions}>
                <div className={styles.field}>
                  <span>Modo de recorrência</span>
                  <div className={styles.modeButtons}>
                    {(["daily", "weekly", "monthly"] as RecurrenceMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`${styles.modeBtn} ${recurrenceMode === mode ? styles.modeBtnActive : ""}`}
                        onClick={() => setRecurrenceMode(mode)}
                      >
                        {MODE_LABELS[mode]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className={styles.field}>
                  <span>Quantidade de ocorrências</span>
                  <input
                    type="number"
                    min={2}
                    max={52}
                    value={recurrenceCount}
                    onChange={(e) => setRecurrenceCount(Math.max(2, Math.min(52, Number(e.target.value))))}
                  />
                </div>
              </div>
            )}

            <div className={styles.dialogActions}>
              <button
                type="button"
                className={styles.rejectBtn}
                onClick={closeConfirmDialog}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={styles.confirmBtn}
                onClick={handleConfirm}
                disabled={busyId === confirmingId}
              >
                {busyId === confirmingId
                  ? "Confirmando…"
                  : recurring
                    ? `Confirmar ${recurrenceCount} eventos`
                    : "Confirmar e criar evento"}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmResult && confirmResult.dates.length > 1 && (
        <div className={styles.overlay} onClick={closeConfirmDialog}>
          <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
            <h2 className={styles.dialogTitle}>Eventos criados</h2>
            <p className={styles.dialogSubtext}>
              {confirmResult.dates.length} eventos {MODE_LABELS[confirmResult.recurrenceMode!]?.toLowerCase()}s foram criados no Google Calendar:
            </p>
            <ul className={styles.datesList}>
              {confirmResult.dates.map((d, i) => (
                <li key={i} className={styles.dateItem}>
                  <span className={styles.dateNumber}>{i + 1}</span>
                  {formatDateShort(d.start, timezone)}
                </li>
              ))}
            </ul>
            <div className={styles.dialogActions}>
              <button
                type="button"
                className={styles.confirmBtn}
                onClick={closeConfirmDialog}
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusPill({ status }: { status: BookingRequest["status"] }) {
  const map = {
    pending: { label: "Pendente", cls: styles.pillPending },
    confirmed: { label: "Confirmado", cls: styles.pillConfirmed },
    rejected: { label: "Recusado", cls: styles.pillRejected },
    canceled: { label: "Cancelado", cls: styles.pillCanceled },
  } as const;
  const info = map[status];
  return <span className={`${styles.pill} ${info.cls}`}>{info.label}</span>;
}
