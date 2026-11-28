const feCode = `// Frontend notices contract drift
export type UserDto = {
  id: string
  displayName: string  // ← API still returns "name"
}`;

const beCodeBefore = `// Backend route (current)
res.json({
  id: user.id,
  name: user.name
})`;

const beCodeAfter = `// Backend route (proposed)
res.json({
  id: user.id,
  displayName: user.name
})`;

const beats = [
  "Mismatch found",
  "Peer discovered",
  "Inspect requested",
  "Backend inspects",
  "Findings return",
  "Change proposed",
  "Approval required",
  "Approved · result"
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setHtml(id, value) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = value;
}

function setBeat(index) {
  document.querySelectorAll("#beats li").forEach((li, i) => {
    li.classList.toggle("active", i === index);
  });
}

function fly(direction) {
  const packet = document.getElementById("packet");
  if (!packet || reducedMotion()) return;
  packet.classList.remove("fly", "fly-back");
  void packet.offsetWidth;
  packet.classList.add(direction === "back" ? "fly-back" : "fly");
}

async function runDemo() {
  const beatsEl = document.getElementById("beats");
  if (beatsEl) {
    beatsEl.innerHTML = beats.map((b) => `<li>${b}</li>`).join("");
  }

  const approval = document.getElementById("approval");
  const approveBtn = document.getElementById("approve-btn");
  const denyBtn = document.getElementById("deny-btn");

  while (true) {
    if (approval) approval.hidden = true;
    setText("fe-code", feCode);
    setText("be-code", beCodeBefore);
    setHtml("fe-agent", "<strong>Frontend agent</strong>Idle");
    setHtml("be-agent", "<strong>Backend agent</strong>Idle");
    setBeat(-1);
    await sleep(900);

    setBeat(0);
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong>Type error: API returns <code>name</code>, client expects <code>displayName</code>."
    );
    await sleep(1600);

    setBeat(1);
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong>Discovering peers via Aroko MCP… found <code>backend</code>."
    );
    await sleep(1400);

    setBeat(2);
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong><code>pairmesh_ask</code> → backend: inspect user DTO contract."
    );
    fly("forward");
    await sleep(1300);

    setBeat(3);
    setHtml(
      "be-agent",
      "<strong>Backend agent</strong>Inspecting <code>routes/users.ts</code> in its own repository."
    );
    await sleep(1700);

    setBeat(4);
    setHtml(
      "be-agent",
      "<strong>Backend agent</strong>Finding: response still emits <code>name</code>."
    );
    fly("back");
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong>Received inspection result from backend peer."
    );
    await sleep(1600);

    setBeat(5);
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong><code>pairmesh_propose_change</code>: map response to <code>displayName</code>."
    );
    fly("forward");
    setText("be-code", beCodeAfter);
    await sleep(1400);

    setBeat(6);
    setHtml(
      "be-agent",
      "<strong>Backend agent</strong>Proposal waiting — human approval required."
    );
    if (approval) approval.hidden = false;
    await sleep(reducedMotion() ? 800 : 1800);

    // Auto-play approval for the looping demo (illustrative).
    if (approveBtn) {
      approveBtn.focus({ preventScroll: true });
    }
    await sleep(700);
    if (approval) approval.hidden = true;

    setBeat(7);
    setHtml(
      "be-agent",
      "<strong>Backend agent</strong>Approved once in Control Center. Applying change."
    );
    fly("back");
    setHtml(
      "fe-agent",
      "<strong>Frontend agent</strong>Result returned. Contract aligned — still owner-controlled."
    );
    await sleep(2600);
  }
}

// Interactive buttons pause briefly then continue the loop narrative.
document.getElementById("approve-btn")?.addEventListener("click", () => {
  const approval = document.getElementById("approval");
  if (approval) approval.hidden = true;
  setHtml(
    "be-agent",
    "<strong>Backend agent</strong>Owner approved once. Apply proceeds under local policy."
  );
});
document.getElementById("deny-btn")?.addEventListener("click", () => {
  const approval = document.getElementById("approval");
  if (approval) approval.hidden = true;
  setHtml("be-agent", "<strong>Backend agent</strong>Owner denied. No apply.");
  setHtml("fe-agent", "<strong>Frontend agent</strong>Proposal denied by receiver.");
});

void runDemo();
