const state = {
  me: null,
  view: "overview"
};

const els = {
  login: document.getElementById("login"),
  overview: document.getElementById("overview"),
  devices: document.getElementById("devices"),
  apps: document.getElementById("apps"),
  activity: document.getElementById("activity"),
  overviewLede: document.getElementById("overview-lede"),
  overviewStats: document.getElementById("overview-stats"),
  authMethods: document.getElementById("auth-methods"),
  deviceList: document.getElementById("device-list"),
  appList: document.getElementById("app-list"),
  activityList: document.getElementById("activity-list"),
  loginError: document.getElementById("login-error"),
  devLogin: document.getElementById("dev-login"),
  signOut: document.getElementById("sign-out")
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {})
    },
    ...options
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const error = new Error(data.error || `request_failed_${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function show(view) {
  for (const key of ["login", "overview", "devices", "apps", "activity"]) {
    els[key].classList.toggle("hidden", key !== view);
  }
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.view === view);
  });
}

async function refresh() {
  try {
    state.me = await api("/api/portal/me");
    els.signOut.classList.remove("hidden");
    document.querySelector(".tabs").classList.remove("hidden");
    await renderView(state.view === "login" ? "overview" : state.view);
  } catch (error) {
    state.me = null;
    els.signOut.classList.add("hidden");
    document.querySelector(".tabs").classList.add("hidden");
    show("login");
    const cfg = await api("/api/portal/public-config").catch(() => ({
      githubConfigured: false,
      magicLinkEnabled: true,
      devLoginAllowed: false
    }));
    els.devLogin.classList.toggle("hidden", !cfg.devLoginAllowed);
    if (error.status && error.status !== 401) {
      els.loginError.textContent = error.message;
    }
  }
}

async function renderView(view) {
  state.view = view;
  show(view);
  if (view === "overview") {
    const data = await api("/api/portal/overview");
    const me = state.me || (await api("/api/portal/me"));
    state.me = me;
    els.overviewLede.textContent = `Signed in as ${data.login || data.subject}.`;
    els.overviewStats.innerHTML = `
      <div class="stat"><strong>${data.deviceCount}</strong><span class="meta">Devices</span></div>
      <div class="stat"><strong>${data.onlineDeviceCount}</strong><span class="meta">Online</span></div>
      <div class="stat"><strong>${data.grantCount}</strong><span class="meta">App grants</span></div>
      <div class="stat"><strong>${data.recentEvents}</strong><span class="meta">Recent events</span></div>`;
    const methods = me.methods || {};
    els.authMethods.innerHTML = `
      <article class="card">
        <header><strong>Connected authentication</strong></header>
        <div class="meta">GitHub: ${methods.github ? escapeHtml(me.githubLogin || "connected") : "not connected"}</div>
        <div class="meta">Email: ${methods.email ? escapeHtml(me.email || "verified") : "not connected"}</div>
        ${
          methods.github
            ? ""
            : `<p class="meta"><a href="/oauth/github/login?link=1&redirect=${encodeURIComponent("/portal/")}">Link GitHub</a></p>`
        }
        ${
          methods.email
            ? ""
            : `<form id="link-email-form" class="dev-login" style="max-width:none;margin-top:0.75rem">
                <label for="link-email">Link verified email</label>
                <input id="link-email" type="email" autocomplete="email" placeholder="you@example.com" required />
                <button type="submit" class="primary">Email magic link to link</button>
                <p id="link-email-status" class="meta" role="status"></p>
              </form>`
        }
        <p class="meta" style="margin-top:0.75rem">
          <button type="button" class="danger" id="revoke-sessions">Sign out everywhere</button>
        </p>
      </article>`;
  }
  if (view === "devices") {
    const data = await api("/api/portal/devices");
    els.deviceList.innerHTML = data.devices.length
      ? data.devices
          .map(
            (device) => `
        <article class="card">
          <header>
            <div>
              <strong>${escapeHtml(device.label)}</strong>
              <div class="meta">${escapeHtml(device.deviceId)}</div>
            </div>
            <span class="pill ${device.online ? "ok" : "off"}">${device.online ? "online" : "offline"}</span>
          </header>
          <div class="meta">Last seen: ${escapeHtml(device.lastSeenAt || "never")}</div>
          <div class="meta">Created: ${escapeHtml(device.createdAt)}</div>
          ${
            device.revokedAt
              ? `<div class="meta">Revoked: ${escapeHtml(device.revokedAt)}</div>`
              : `<button type="button" class="danger" data-revoke-device="${escapeHtml(device.deviceId)}">Revoke device</button>`
          }
        </article>`
          )
          .join("")
      : `<p class="meta">No devices enrolled yet.</p>`;
  }
  if (view === "apps") {
    const data = await api("/api/portal/grants");
    els.appList.innerHTML = data.grants.length
      ? data.grants
          .map(
            (grant) => `
        <article class="card">
          <header>
            <div>
              <strong>${escapeHtml(grant.clientId || "MCP client")}</strong>
              <div class="meta">${escapeHtml(grant.grantId)}</div>
            </div>
            <span class="pill ${grant.revokedAt ? "off" : "ok"}">${grant.revokedAt ? "revoked" : "active"}</span>
          </header>
          <div class="meta">Device: ${escapeHtml(grant.deviceId)}</div>
          <div class="meta">Scopes: ${escapeHtml((grant.scopes || []).join(" ") || "—")}</div>
          <div class="meta">Peers: ${escapeHtml((grant.peerAllowlist || []).join(", ") || "all visible peers")}</div>
          ${
            grant.revokedAt
              ? ""
              : `<button type="button" class="danger" data-revoke-grant="${escapeHtml(grant.grantId)}">Revoke access</button>`
          }
        </article>`
          )
          .join("")
      : `<p class="meta">No connected applications.</p>`;
  }
  if (view === "activity") {
    const data = await api("/api/portal/activity");
    els.activityList.innerHTML = data.events.length
      ? data.events
          .map(
            (event) => `
        <article class="card">
          <strong>${escapeHtml(event.type)}</strong>
          <div class="meta">${escapeHtml(event.at)}</div>
          <div class="meta">${escapeHtml(
            [event.deviceId, event.grantId, event.toolName, event.detail]
              .filter(Boolean)
              .join(" · ") || "—"
          )}</div>
        </article>`
          )
          .join("")
      : `<p class="meta">No activity yet.</p>`;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    void renderView(tab.dataset.view);
  });
});

els.signOut.addEventListener("click", async () => {
  await api("/api/portal/logout", { method: "POST", body: "{}" });
  await refresh();
});

els.devLogin.addEventListener("submit", async (event) => {
  event.preventDefault();
  els.loginError.textContent = "";
  try {
    await api("/api/portal/dev-login", {
      method: "POST",
      body: JSON.stringify({ subject: document.getElementById("dev-subject").value })
    });
    await refresh();
  } catch (error) {
    els.loginError.textContent = error.message;
  }
});

document.body.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.dataset.revokeDevice) {
    await api("/api/portal/devices/revoke", {
      method: "POST",
      body: JSON.stringify({ deviceId: target.dataset.revokeDevice })
    });
    await renderView("devices");
  }
  if (target.dataset.revokeGrant) {
    await api("/api/portal/grants/revoke", {
      method: "POST",
      body: JSON.stringify({ grantId: target.dataset.revokeGrant })
    });
    await renderView("apps");
  }
  if (target.id === "revoke-sessions") {
    await api("/api/portal/sessions/revoke-all", { method: "POST", body: "{}" });
    await refresh();
  }
});

document.body.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.id !== "link-email-form") return;
  event.preventDefault();
  const status = document.getElementById("link-email-status");
  const email = document.getElementById("link-email")?.value?.trim();
  if (!email) return;
  try {
    await api("/api/portal/link/email", {
      method: "POST",
      body: JSON.stringify({ email })
    });
    if (status) {
      status.textContent =
        "If that address can receive mail, a link to confirm ownership is on its way.";
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  }
});

void refresh();
