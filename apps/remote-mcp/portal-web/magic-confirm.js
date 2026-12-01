const params = new URLSearchParams(location.search);
const id = params.get("id") ?? "";
const token = params.get("token") ?? "";
const summary = document.getElementById("summary");
const form = document.getElementById("confirm-form");
const errorEl = document.getElementById("error");

async function boot() {
  if (!id || !token) {
    summary.textContent = "This sign-in link is incomplete.";
    return;
  }
  const peek = await fetch(
    `/auth/magic/peek?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`
  ).then((r) => r.json());
  if (peek.status === "expired") {
    summary.textContent = "This link has expired. Request a new one.";
    return;
  }
  if (peek.status === "consumed") {
    summary.textContent = "This link was already used.";
    return;
  }
  if (peek.status !== "ok") {
    summary.textContent = "This link is invalid.";
    return;
  }
  summary.textContent = "Link verified. Confirm to create your signed-in session.";
  form.classList.remove("hidden");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorEl.textContent = "";
  try {
    const response = await fetch("/auth/magic/confirm", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ id, token })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "confirm_failed");
    location.href = data.redirect || "/portal/";
  } catch (error) {
    errorEl.textContent = error instanceof Error ? error.message : String(error);
  }
});

void boot();
