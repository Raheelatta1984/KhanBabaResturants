"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ALERT_DEPARTMENT_LABELS,
  ALERT_EVENTS,
  ALERT_SOUNDS,
  eventTypesForRole,
  type AlertEventType,
  type AlertOverride,
  type AlertPrefs,
  type AlertPrefsByEvent,
} from "@/lib/alerts";
import { ROLE_LABELS, type Role } from "@/lib/auth/core";
import type { StaffAlertListRow } from "@/lib/alerts-store";
import { Icon } from "../Icon";
import { playAlertSound, unlockAlertSound } from "./alert-sound";

/**
 * Master alert setup (administrator screen).
 *
 * Two levels, both administrator-only on the server:
 *   1. Department defaults — the sound counter, kitchen, delivery and
 *      click-&-collect screens hear for each type of request.
 *   2. Per-login overrides — one named staff login may differ from its
 *      department default (a quieter counter terminal, a silent office copy).
 *
 * Managers see this page read-only; counter/kitchen logins never see it at
 * all. "Test" only plays the draft sound on THIS screen — it saves nothing,
 * which is also why staff screens may preview but never change their sound.
 */

type SaveState = { key: string; busy: boolean; message: string; ok: boolean };

function PrefsControls({
  prefs,
  disabled,
  onChange,
}: {
  prefs: AlertPrefs;
  disabled: boolean;
  onChange: (next: AlertPrefs) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="form-grid">
        <div className="field">
          <span className="label">Sound</span>
          <select
            className="select"
            value={prefs.sound}
            disabled={disabled || !prefs.enabled}
            onChange={(e) =>
              onChange({ ...prefs, sound: e.target.value as AlertPrefs["sound"] })
            }
          >
            {ALERT_SOUNDS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <span className="tiny muted">
            {ALERT_SOUNDS.find((s) => s.id === prefs.sound)?.blurb}
          </span>
        </div>
        <div className="field">
          <span className="label">Play sound</span>
          <select
            className="select"
            value={prefs.repeat}
            disabled={disabled || !prefs.enabled}
            onChange={(e) => onChange({ ...prefs, repeat: Number(e.target.value) })}
          >
            <option value={1}>Once</option>
            <option value={2}>Twice</option>
            <option value={3}>Three times</option>
          </select>
          <span className="tiny muted">Back-to-back repeats for a busy room.</span>
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <span className="label">Volume — {prefs.volume}%</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={prefs.volume}
            disabled={disabled || !prefs.enabled}
            onChange={(e) => onChange({ ...prefs, volume: Number(e.target.value) })}
            style={{ width: "100%", accentColor: "var(--accent)" }}
            aria-label="Volume"
          />
        </div>
      </div>
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
        <label className="check">
          <input
            type="checkbox"
            checked={prefs.enabled}
            disabled={disabled}
            onChange={(e) => onChange({ ...prefs, enabled: e.target.checked })}
          />
          Sound on for this desk
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={prefs.banner}
            disabled={disabled}
            onChange={(e) => onChange({ ...prefs, banner: e.target.checked })}
          />
          Show banner + notification
        </label>
        <label className="check" title="The screen reads the order out loud — customer, location, items and whether the money is already paid — so staff away from the screen still hear it.">
          <input
            type="checkbox"
            checked={prefs.speak}
            disabled={disabled || !prefs.enabled}
            onChange={(e) => onChange({ ...prefs, speak: e.target.checked })}
          />
          Read the order out loud
        </label>
      </div>
    </div>
  );
}

async function postAlert(body: Record<string, unknown>): Promise<void> {
  const res = await fetch("/api/ops/alerts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || "Could not save alert settings");
}

export function AlertAdmin({
  isAdmin,
  masterEnabled: initialMaster,
  defaults,
  staff,
}: {
  isAdmin: boolean;
  masterEnabled: boolean;
  defaults: AlertPrefsByEvent;
  staff: StaffAlertListRow[];
}) {
  const router = useRouter();
  const [master, setMaster] = useState(initialMaster);
  const [deptDrafts, setDeptDrafts] = useState<AlertPrefsByEvent>(defaults);
  const [save, setSave] = useState<SaveState>({ key: "", busy: false, message: "", ok: true });
  const [openStaffId, setOpenStaffId] = useState<number | null>(null);
  // Per-login editor drafts: event -> {custom: boolean, prefs}
  const [staffDrafts, setStaffDrafts] = useState<
    Record<number, Partial<Record<AlertEventType, { custom: boolean; prefs: AlertPrefs }>>>
  >({});

  async function run(key: string, fn: () => Promise<void>, success: string) {
    setSave({ key, busy: true, message: "", ok: true });
    try {
      await fn();
      setSave({ key, busy: false, message: success, ok: true });
      router.refresh();
    } catch (error) {
      setSave({
        key,
        busy: false,
        message: error instanceof Error ? error.message : "Could not save",
        ok: false,
      });
    }
  }

  async function preview(prefs: AlertPrefs) {
    await unlockAlertSound();
    playAlertSound(prefs);
  }

  function draftFor(member: StaffAlertListRow, event: AlertEventType) {
    const existing = staffDrafts[member.id]?.[event];
    if (existing) return existing;
    const custom = member.override[event];
    return {
      custom: Boolean(custom),
      prefs: custom ?? defaults[event],
    };
  }

  function setStaffDraft(member: StaffAlertListRow, event: AlertEventType, next: { custom: boolean; prefs: AlertPrefs }) {
    setStaffDrafts((prev) => ({
      ...prev,
      [member.id]: { ...(prev[member.id] ?? {}), [event]: next },
    }));
  }

  function buildOverride(member: StaffAlertListRow): AlertOverride {
    const out: AlertOverride = {};
    for (const event of eventTypesForRole(member.role)) {
      const draft = draftFor(member, event);
      if (draft.custom) out[event] = draft.prefs;
    }
    return out;
  }

  const disabled = !isAdmin;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h3>Master switch</h3>
            <span className="tiny muted">
              Off silences every counter, kitchen, delivery and click-&amp;-collect screen at once.
            </span>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={master}
              disabled={disabled || save.busy}
              onChange={(e) => {
                const next = e.target.checked;
                setMaster(next);
                void run(
                  "master",
                  () => postAlert({ action: "set_master", enabled: next }),
                  next ? "Alert sounds are on for every desk." : "All alert sounds are off.",
                );
              }}
            />
            <span>Alert sounds on</span>
          </label>
        </div>
        {save.key === "master" && save.message ? (
          <div className={`notice ${save.ok ? "notice-green" : "notice-red"}`}>{save.message}</div>
        ) : null}
        {!isAdmin ? (
          <div className="notice" style={{ marginTop: 12 }}>
            <Icon name="shield" size={15} />
            <span>
              Read-only for managers. Alert choices are master data: only an
              administrator can change them, and staff screens simply play the
              sound they are given.
            </span>
          </div>
        ) : null}
      </section>

      <section>
        <div className="panel-head">
          <h3 style={{ fontSize: "1.15rem" }}>Department defaults</h3>
          <span className="tiny muted">The sound each desk (and login) inherits</span>
        </div>
        <div className="alert-prefs-grid">
          {ALERT_EVENTS.map((meta) => {
            const prefs = deptDrafts[meta.type];
            const key = `dept-${meta.type}`;
            return (
              <article key={meta.type} className="panel" style={{ marginTop: 0 }}>
                <div className="row" style={{ marginBottom: 6 }}>
                  <b>{meta.label}</b>
                  <span className="badge badge-amber">
                    {ALERT_DEPARTMENT_LABELS[meta.department]}
                  </span>
                </div>
                <p className="tiny muted" style={{ marginBottom: 14 }}>
                  <b style={{ color: "var(--text)" }}>{meta.audience}.</b> {meta.description}
                </p>
                <PrefsControls
                  prefs={prefs}
                  disabled={disabled}
                  onChange={(next) =>
                    setDeptDrafts((prev) => ({ ...prev, [meta.type]: next }))
                  }
                />
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => void preview(prefs)}
                  >
                    <Icon name="play" size={13} /> Test sound
                  </button>
                  {isAdmin ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={save.busy}
                      onClick={() =>
                        void run(
                          key,
                          () =>
                            postAlert({
                              action: "set_department",
                              event: meta.type,
                              prefs,
                            }),
                          `${meta.label}: saved for the ${ALERT_DEPARTMENT_LABELS[meta.department].toLowerCase()} desk.`,
                        )
                      }
                    >
                      <Icon name="check" size={13} />{" "}
                      {save.key === key && save.busy ? "Saving…" : "Save for this desk"}
                    </button>
                  ) : null}
                </div>
                {save.key === key && save.message ? (
                  <div
                    className={`notice ${save.ok ? "notice-green" : "notice-red"}`}
                    style={{ marginTop: 12 }}
                  >
                    {save.message}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h3>Per-login alerts</h3>
            <span className="tiny muted">
              Optional: one named login can differ from its department default.
              Unticked alerts inherit the desk sound above.
            </span>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Login</th>
                <th>Role / desk</th>
                <th>Alert settings</th>
                {isAdmin ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {staff.map((member) => {
                const customCount = Object.keys(member.override).length;
                const open = openStaffId === member.id;
                return (
                  <tr key={member.id}>
                    <td>
                      <b>{member.name}</b>
                      <div className="tiny muted">{member.email}</div>
                    </td>
                    <td>
                      <span className="tag">{ROLE_LABELS[member.role as Role]}</span>
                      {!member.active ? (
                        <span className="badge badge-muted" style={{ marginLeft: 6 }}>
                          Disabled
                        </span>
                      ) : null}
                    </td>
                    <td>
                      {customCount === 0 ? (
                        <span className="badge badge-green">Department default</span>
                      ) : (
                        <span className="badge badge-amber">
                          Custom × {customCount}
                        </span>
                      )}
                      {open ? (
                        <div style={{ display: "grid", gap: 16, marginTop: 14, minWidth: 300 }}>
                          {eventTypesForRole(member.role).map((event) => {
                            const meta = ALERT_EVENTS.find((e) => e.type === event)!;
                            const draft = draftFor(member, event);
                            return (
                              <div key={event} className="panel" style={{ marginTop: 0, padding: 16 }}>
                                <label className="check" style={{ marginBottom: docMargin(draft.custom) }}>
                                  <input
                                    type="checkbox"
                                    checked={draft.custom}
                                    disabled={disabled}
                                    onChange={(e) =>
                                      setStaffDraft(member, event, {
                                        ...draft,
                                        custom: e.target.checked,
                                      })
                                    }
                                  />
                                  <span>
                                    <b>{meta.label}</b>
                                    <span className="tiny muted" style={{ display: "block" }}>
                                      {draft.custom
                                        ? `Custom sound for ${member.name}`
                                        : `Inherits the ${ALERT_DEPARTMENT_LABELS[meta.department].toLowerCase()} default`}
                                    </span>
                                  </span>
                                </label>
                                {draft.custom ? (
                                  <>
                                    <PrefsControls
                                      prefs={draft.prefs}
                                      disabled={disabled}
                                      onChange={(next) =>
                                        setStaffDraft(member, event, { custom: true, prefs: next })
                                      }
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      style={{ marginTop: 10 }}
                                      onClick={() => void preview(draft.prefs)}
                                    >
                                      <Icon name="play" size={13} /> Test sound
                                    </button>
                                  </>
                                ) : null}
                              </div>
                            );
                          })}
                          {isAdmin ? (
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={save.busy}
                                onClick={() =>
                                  void run(
                                    `staff-${member.id}`,
                                    () =>
                                      postAlert({
                                        action: "set_staff",
                                        staffId: member.id,
                                        override: buildOverride(member),
                                      }),
                                    `${member.name}'s alert sounds saved.`,
                                  )
                                }
                              >
                                Save {member.name.split(" ")[0]}&apos;s alerts
                              </button>
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                disabled={save.busy}
                                onClick={() =>
                                  void run(
                                    `staff-${member.id}`,
                                    () =>
                                      postAlert({
                                        action: "set_staff",
                                        staffId: member.id,
                                        override: null,
                                      }),
                                    `${member.name} is back on the department default.`,
                                  )
                                }
                              >
                                Reset to department default
                              </button>
                            </div>
                          ) : null}
                          {save.key === `staff-${member.id}` && save.message ? (
                            <div className={`notice ${save.ok ? "notice-green" : "notice-red"}`}>
                              {save.message}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    {isAdmin ? (
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setOpenStaffId(open ? null : member.id)}
                        >
                          <Icon name="bell" size={14} /> {open ? "Close" : "Alerts"}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="tiny muted" style={{ marginTop: 12 }}>
          Changes reach screens that are already signed in within a few seconds —
          no restart needed. Staff can tap “Enable alert sound” and preview their
          sound, but the choice itself can only be changed here, by an
          administrator.
        </p>
      </section>
    </div>
  );
}

function docMargin(custom: boolean): number {
  return custom ? 12 : 0;
}
