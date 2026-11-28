const params = new URLSearchParams(location.search);
const form = document.getElementById("consent-form");
const summary = document.getElementById("summary");
const errorEl = document.getElementById("consent-error");
const canList = document.getElementById("can-list");
const deviceSelect = document.getElementById("device_id");

const fields = [
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope"
];

for (const field of fields) {
  const el = document.getElementById(field);
  if (el) el.value = params.get(field) ?? "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function boot() {
  try {
    const me = await fetch("/api/portal/me", { credentials: "same-origin" }).then(async (r) => {
      if (r.status === 401) {
        const next = encodeURIComponent(location.pathname + location.search);
        location.href = `/portal/?next=${next}`;
        return null;
      }
      return r.json();
    });
    if (!me) return;

    const devices = await fetch("/api/portal/devices", { credentials: "same-origin" }).then((r) =>
      r.json()
    );
    const active = (devices.devices || []).filter((d) => !d.revokedAt);
    if (!active.length) {
      summary.textContent =
        "No enrolled devices. Run `aroko remote-mcp enroll` on a machine first, then retry authorization.";
      return;
    }

    summary.textContent = `${params.get("client_id") || "An MCP application"} is requesting access to your Aroko account (${me.login || me.subject}).`;
    const scopes = (params.get("scope") || "").split(/\s+/).filter(Boolean);
    canList.innerHTML = (scopes.length ? scopes : ["mcp:status", "mcp:peers", "mcp:ask"])
      .map((scope) => `<li>${escapeHtml(scope)}</li>`)
      .join("");
    deviceSelect.innerHTML = active
      .map(
        (device) =>
          `<option value="${escapeHtml(device.deviceId)}">${escapeHtml(device.label)} (${escapeHtml(device.deviceId)})</option>`
      )
      .join("");
    form.classList.remove("hidden");
  } catch (error) {
    summary.textContent = "Unable to load consent details.";
    errorEl.textContent = error instanceof Error ? error.message : String(error);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorEl.textContent = "";
  const formData = new FormData(form);
  const body = Object.fromEntries(formData.entries());
  body.decision = event.submitter?.value || "approve";
  body.allow_all_peers = formData.get("allow_all_peers") === "true";
  try {
    const response = await fetch("/oauth/consent", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "consent_failed");
    if (data.redirect) {
      location.href = data.redirect;
      return;
    }
    throw new Error("missing_redirect");
  } catch (error) {
    errorEl.textContent = error instanceof Error ? error.message : String(error);
  }
});

void boot();
