const params = new URLSearchParams(location.search);
const next = params.get("next") || "/portal/";
const statusEl = document.getElementById("auth-status");
const errorEl = document.getElementById("auth-error");
const github = document.getElementById("github-login");

github.href = `/oauth/github/login?redirect=${encodeURIComponent(next)}`;

async function boot() {
  const cfg = await fetch("/api/portal/public-config").then((r) => r.json());
  if (!cfg.githubConfigured) {
    github.classList.add("hidden");
  }
  if (cfg.magicLinkEnabled === false) {
    document.getElementById("email-submit").disabled = true;
    statusEl.textContent = "Email sign-in is not configured on this gateway.";
  }
}

document.getElementById("email-submit").addEventListener("click", async () => {
  errorEl.textContent = "";
  statusEl.textContent = "";
  const email = document.getElementById("email").value.trim();
  if (!email) {
    errorEl.textContent = "Enter your email address.";
    return;
  }
  try {
    const response = await fetch("/auth/magic/request", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ email, redirect: next })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "request_failed");
    statusEl.textContent =
      "If that address can receive mail, a sign-in link is on its way. It expires in 10 minutes.";
  } catch (error) {
    errorEl.textContent = error instanceof Error ? error.message : String(error);
  }
});

void boot();
