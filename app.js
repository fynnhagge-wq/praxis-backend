const SLOT_MINUTES = 50;

// API-Basis konfigurierbar über Query ?apiBase=https://... oder localStorage.
const API_BASE = (() => {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("apiBase");
    if (fromQuery) {
      const trimmed = fromQuery.replace(/\/$/, "");
      localStorage.setItem("apiBase", trimmed);
      return trimmed;
    }
    const stored = localStorage.getItem("apiBase");
    if (stored) {
      return stored;
    }
  } catch (_) {
    // ignore storage errors
  }
  return (window.APP_API_BASE || "").replace(/\/$/, "");
})();

const apiUrl = (path) => `${API_BASE}${path}`;

const loginSection = document.getElementById("login-section");
const appSection = document.getElementById("app-section");
const loginForm = document.getElementById("login-form");
const loginMessage = document.getElementById("login-message");
const logoutBtn = document.getElementById("logout-btn");
const loggedInUser = document.getElementById("logged-in-user");

function showLogin() {
  loginSection.style.display = "";
  appSection.style.display = "none";
}

function showApp(username) {
  loginSection.style.display = "none";
  appSection.style.display = "";
  if (loggedInUser) {
    loggedInUser.textContent = username || "";
  }
}

async function checkAuth() {
  try {
    const res = await fetch(apiUrl("/api/auth/status"), { credentials: "include" });
    const data = await res.json();
    if (data.authenticated) {
      showApp(data.username);
      setTodayDefaults();
      return;
    }
  } catch (_) {
    // ignore
  }
  showLogin();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;

  try {
    const res = await fetch(apiUrl("/api/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (data.ok) {
      loginMessage.textContent = "";
      showApp(username);
      setTodayDefaults();
    } else {
      loginMessage.textContent = data.message || "Anmeldung fehlgeschlagen.";
      loginMessage.className = "message error";
    }
  } catch (_) {
    loginMessage.textContent = "Server nicht erreichbar.";
    loginMessage.className = "message error";
  }
});

logoutBtn.addEventListener("click", async () => {
  try {
    await fetch(apiUrl("/api/logout"), { method: "POST", credentials: "include" });
  } catch (_) {
    // ignore
  }
  showLogin();
});

function handleUnauthorized(response) {
  if (response.status === 401) {
    showLogin();
    return true;
  }
  return false;
}

const form = document.getElementById("appointment-form");
const patientNameInput = document.getElementById("patient-name");
const appointmentDateInput = document.getElementById("appointment-date");
const workHoursInput = document.getElementById("work-hours");
const formMessage = document.getElementById("form-message");

const viewDateInput = document.getElementById("view-date");
const daySummary = document.getElementById("day-summary");
const appointmentsList = document.getElementById("appointments-list");

function slotsPerDay(hours) {
  return Math.floor((Number(hours) * 60) / SLOT_MINUTES);
}

function minutesToHm(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${m}min`;
}

async function getDayAppointments(date) {
  const response = await fetch(apiUrl(`/api/appointments?date=${encodeURIComponent(date)}`), { credentials: "include" });
  if (handleUnauthorized(response)) {
    return [];
  }
  if (!response.ok) {
    throw new Error("Termine konnten nicht geladen werden.");
  }
  return response.json();
}

function setMessage(text, type = "") {
  formMessage.textContent = text;
  formMessage.className = `message ${type}`.trim();
}

async function addAppointment(patient, date, workHours) {
  try {
    const response = await fetch(apiUrl("/api/appointments"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "include",
      body: JSON.stringify({ patient, date, workHours })
    });

    if (handleUnauthorized(response)) {
      return { ok: false, message: "Sitzung abgelaufen. Bitte erneut anmelden." };
    }

    const payload = await response.json().catch(() => ({ ok: false, message: "Unbekannter Fehler." }));
    if (!response.ok) {
      return { ok: false, message: payload.message || "Termin konnte nicht eingetragen werden." };
    }

    return payload;
  } catch (error) {
    return { ok: false, message: "Server nicht erreichbar. Bitte Anwendung neu laden und Server prüfen." };
  }
}

async function renameAppointment(id, patient) {
  try {
    const response = await fetch(apiUrl(`/api/appointments/${id}/rename`), {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "include",
      body: JSON.stringify({ patient })
    });
    if (handleUnauthorized(response)) {
      return { ok: false, message: "Sitzung abgelaufen. Bitte erneut anmelden." };
    }
    return response.json().catch(() => ({ ok: false, message: "Unbekannter Fehler." }));
  } catch (error) {
    return { ok: false, message: "Server nicht erreichbar." };
  }
}

async function moveAppointment(id, date, workHours) {
  try {
    const response = await fetch(apiUrl(`/api/appointments/${id}/move`), {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "include",
      body: JSON.stringify({ date, workHours })
    });
    if (handleUnauthorized(response)) {
      return { ok: false, message: "Sitzung abgelaufen. Bitte erneut anmelden." };
    }
    return response.json().catch(() => ({ ok: false, message: "Unbekannter Fehler." }));
  } catch (error) {
    return { ok: false, message: "Server nicht erreichbar." };
  }
}

async function deleteAppointment(id) {
  try {
    const response = await fetch(apiUrl(`/api/appointments/${id}`), { method: "DELETE", credentials: "include" });
    if (handleUnauthorized(response)) {
      return { ok: false, message: "Sitzung abgelaufen. Bitte erneut anmelden." };
    }
    return response.json().catch(() => ({ ok: false, message: "Unbekannter Fehler." }));
  } catch (error) {
    return { ok: false, message: "Server nicht erreichbar." };
  }
}

function setTodayDefaults() {
  const today = new Date().toISOString().slice(0, 10);
  appointmentDateInput.value = today;
  viewDateInput.value = today;
  renderDay(today);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const patient = patientNameInput.value.trim();
  const date = appointmentDateInput.value;
  const workHours = Number(workHoursInput.value);

  if (!patient) {
    setMessage("Bitte Patientennamen eingeben.", "error");
    return;
  }

  if (!date) {
    setMessage("Bitte Datum wählen.", "error");
    return;
  }

  const result = await addAppointment(patient, date, workHours);
  setMessage(result.message, result.ok ? "success" : "error");

  if (result.ok) {
    patientNameInput.value = "";
    viewDateInput.value = date;
    renderDay(date);
  }
});

viewDateInput.addEventListener("change", () => renderDay(viewDateInput.value));
workHoursInput.addEventListener("change", () => renderDay(viewDateInput.value));

appointmentsList.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) {
    return;
  }

  const id = Number(button.dataset.id);
  const action = button.dataset.action;
  const currentDate = viewDateInput.value;
  const workHours = Number(workHoursInput.value);

  if (action === "rename") {
    const currentName = button.dataset.patient || "";
    const newName = window.prompt("Neuer Patientenname:", currentName);
    if (newName === null) {
      return;
    }
    const result = await renameAppointment(id, newName.trim());
    setMessage(result.message, result.ok ? "success" : "error");
    await renderDay(currentDate);
    return;
  }

  if (action === "move") {
    const current = button.dataset.date || currentDate;
    const newDate = window.prompt("Neues Datum (YYYY-MM-DD):", current);
    if (newDate === null) {
      return;
    }
    const result = await moveAppointment(id, newDate.trim(), workHours);
    setMessage(result.message, result.ok ? "success" : "error");
    await renderDay(currentDate);
    return;
  }

  if (action === "delete") {
    const confirmed = window.confirm("Termin wirklich löschen?");
    if (!confirmed) {
      return;
    }
    const result = await deleteAppointment(id);
    setMessage(result.message, result.ok ? "success" : "error");
    await renderDay(currentDate);
  }
});

async function renderDay(date) {
  if (!date) {
    daySummary.textContent = "Bitte Datum wählen.";
    appointmentsList.innerHTML = "";
    return;
  }

  try {
    const list = await getDayAppointments(date);
    const hours = Number(workHoursInput.value);
    const maxSlots = slotsPerDay(hours);
    const usedMinutes = list.length * SLOT_MINUTES;
    const maxMinutes = maxSlots * SLOT_MINUTES;

    daySummary.textContent = `${list.length}/${maxSlots} Termine belegt (${minutesToHm(usedMinutes)} von ${minutesToHm(maxMinutes)}).`;

    if (list.length === 0) {
      appointmentsList.innerHTML = "<li>Noch keine Patienten für diesen Tag.</li>";
      return;
    }

    appointmentsList.innerHTML = list
      .map((item) => {
        const startMinutes = item.slot * SLOT_MINUTES;
        const h = String(Math.floor(startMinutes / 60) + 8).padStart(2, "0");
        const m = String(startMinutes % 60).padStart(2, "0");
        return `<li>
          <div>
            <span>${item.patient}</span>
            <span class="small">Slot ${item.slot + 1} (${h}:${m})</span>
          </div>
          <div class="actions">
            <button type="button" class="secondary" data-action="rename" data-id="${item.id}" data-patient="${item.patient}">Bearbeiten</button>
            <button type="button" class="secondary" data-action="move" data-id="${item.id}" data-date="${item.date}">Verschieben</button>
            <button type="button" class="danger" data-action="delete" data-id="${item.id}">Löschen</button>
          </div>
        </li>`;
      })
      .join("");
  } catch (error) {
    daySummary.textContent = "Fehler beim Laden der Termine.";
    appointmentsList.innerHTML = "";
  }
}

checkAuth();
