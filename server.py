from __future__ import annotations

import os
import re
import sqlite3
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "appointments.db"
SLOT_MINUTES = 50

app = Flask(__name__, static_folder=str(BASE_DIR), static_url_path="")

API_KEY = os.environ.get("API_KEY", "")

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

ALLOWED_STATIC_FILES = {
    "index.html",
    "app.js",
    "styles.css",
    "manifest.json",
    "sw.js",
    "_redirects",
}


def require_api_key(f):
    """Reject requests when API_KEY is set and the caller doesn't provide it."""

    @wraps(f)
    def decorated(*args, **kwargs):
        if API_KEY:
            provided = (
                request.headers.get("X-API-Key", "")
                or request.args.get("apiKey", "")
            )
            if provided != API_KEY:
                return jsonify({"error": "Unauthorized"}), 401
        return f(*args, **kwargs)

    return decorated


def _valid_date(value: str) -> bool:
    """Return True if *value* looks like YYYY-MM-DD."""
    return bool(_DATE_RE.match(value))


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS appointments (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              patient TEXT NOT NULL,
              date TEXT NOT NULL,
              slot INTEGER NOT NULL,
              duration INTEGER NOT NULL DEFAULT 50,
              created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_date_slot ON appointments(date, slot)"
        )


# Ensure the SQLite schema exists even when the app is started via
# "flask run" (where __main__ is not executed).
init_db()


def slots_per_day(hours: int) -> int:
    return (hours * 60) // SLOT_MINUTES


def find_next_slot(conn: sqlite3.Connection, date: str, max_slots: int, exclude_id: int | None = None) -> int | None:
    if exclude_id is None:
        rows = conn.execute("SELECT slot FROM appointments WHERE date = ? ORDER BY slot ASC", (date,)).fetchall()
    else:
        rows = conn.execute(
            "SELECT slot FROM appointments WHERE date = ? AND id != ? ORDER BY slot ASC",
            (date, exclude_id),
        ).fetchall()
    used_slots = {row["slot"] for row in rows}
    if len(used_slots) >= max_slots:
        return None

    next_slot = 0
    while next_slot in used_slots:
        next_slot += 1
    return next_slot


@app.get("/api/appointments")
@require_api_key
def list_appointments():
    date = request.args.get("date", "").strip()
    if not date:
        return jsonify({"error": "Parameter 'date' fehlt."}), 400
    if not _valid_date(date):
        return jsonify({"error": "Ungültiges Datumsformat. Erwartet: YYYY-MM-DD."}), 400

    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, patient, date, slot, duration, created_at FROM appointments WHERE date = ? ORDER BY slot ASC",
            (date,),
        ).fetchall()

    return jsonify(
        [
            {
                "id": row["id"],
                "patient": row["patient"],
                "date": row["date"],
                "slot": row["slot"],
                "duration": row["duration"],
                "createdAt": row["created_at"],
            }
            for row in rows
        ]
    )


@app.post("/api/appointments")
@require_api_key
def add_appointment():
    data = request.get_json(silent=True) or {}
    patient = str(data.get("patient", "")).strip()
    date = str(data.get("date", "")).strip()

    try:
        work_hours = int(data.get("workHours", 8))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "message": "Arbeitsstunden sind ungültig."}), 400

    if not patient:
        return jsonify({"ok": False, "message": "Bitte Patientennamen eingeben."}), 400

    if not date:
        return jsonify({"ok": False, "message": "Bitte Datum wählen."}), 400

    if not _valid_date(date):
        return jsonify({"ok": False, "message": "Ungültiges Datumsformat. Erwartet: YYYY-MM-DD."}), 400

    if work_hours not in (7, 8):
        return jsonify({"ok": False, "message": "Arbeitsstunden müssen 7 oder 8 sein."}), 400

    with get_db() as conn:
        next_slot = find_next_slot(conn, date, slots_per_day(work_hours))
        if next_slot is None:
            return (
                jsonify(
                    {
                        "ok": False,
                        "message": f"Tag ist voll. Maximal {slots_per_day(work_hours)} Termine bei {work_hours} Stunden.",
                    }
                ),
                409,
            )

        created_at = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO appointments(patient, date, slot, duration, created_at) VALUES (?, ?, ?, ?, ?)",
            (patient, date, next_slot, SLOT_MINUTES, created_at),
        )

    return jsonify(
        {
            "ok": True,
            "message": f"Termin eingetragen: {patient} am {date} (Slot {next_slot + 1}).",
        }
    )


@app.patch("/api/appointments/<int:appointment_id>/rename")
@require_api_key
def rename_appointment(appointment_id: int):
    data = request.get_json(silent=True) or {}
    patient = str(data.get("patient", "")).strip()
    if not patient:
        return jsonify({"ok": False, "message": "Bitte Patientennamen eingeben."}), 400

    with get_db() as conn:
        exists = conn.execute("SELECT id FROM appointments WHERE id = ?", (appointment_id,)).fetchone()
        if exists is None:
            return jsonify({"ok": False, "message": "Termin wurde nicht gefunden."}), 404

        conn.execute("UPDATE appointments SET patient = ? WHERE id = ?", (patient, appointment_id))

    return jsonify({"ok": True, "message": "Terminname wurde aktualisiert."})


@app.patch("/api/appointments/<int:appointment_id>/move")
@require_api_key
def move_appointment(appointment_id: int):
    data = request.get_json(silent=True) or {}
    new_date = str(data.get("date", "")).strip()
    try:
        work_hours = int(data.get("workHours", 8))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "message": "Arbeitsstunden sind ungültig."}), 400

    if not new_date:
        return jsonify({"ok": False, "message": "Bitte Datum wählen."}), 400
    if not _valid_date(new_date):
        return jsonify({"ok": False, "message": "Ungültiges Datumsformat. Erwartet: YYYY-MM-DD."}), 400
    if work_hours not in (7, 8):
        return jsonify({"ok": False, "message": "Arbeitsstunden müssen 7 oder 8 sein."}), 400

    with get_db() as conn:
        appt = conn.execute("SELECT id, date, patient FROM appointments WHERE id = ?", (appointment_id,)).fetchone()
        if appt is None:
            return jsonify({"ok": False, "message": "Termin wurde nicht gefunden."}), 404

        next_slot = find_next_slot(conn, new_date, slots_per_day(work_hours), exclude_id=appointment_id)
        if next_slot is None:
            return (
                jsonify(
                    {
                        "ok": False,
                        "message": f"Tag ist voll. Maximal {slots_per_day(work_hours)} Termine bei {work_hours} Stunden.",
                    }
                ),
                409,
            )

        conn.execute("UPDATE appointments SET date = ?, slot = ? WHERE id = ?", (new_date, next_slot, appointment_id))

    return jsonify(
        {
            "ok": True,
            "message": f"Termin verschoben auf {new_date} (Slot {next_slot + 1}).",
        }
    )


@app.delete("/api/appointments/<int:appointment_id>")
@require_api_key
def delete_appointment(appointment_id: int):
    with get_db() as conn:
        exists = conn.execute("SELECT id FROM appointments WHERE id = ?", (appointment_id,)).fetchone()
        if exists is None:
            return jsonify({"ok": False, "message": "Termin wurde nicht gefunden."}), 404

        conn.execute("DELETE FROM appointments WHERE id = ?", (appointment_id,))

    return jsonify({"ok": True, "message": "Termin wurde entfernt."})


@app.get("/")
def index():
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/<path:path>")
def static_files(path: str):
    if path not in ALLOWED_STATIC_FILES:
        return jsonify({"error": "Not found"}), 404
    return send_from_directory(BASE_DIR, path)


if __name__ == "__main__":
    init_db()
    app.run(
        host="0.0.0.0",
        port=8080,
        debug=os.environ.get("FLASK_DEBUG", "0") == "1",
    )
