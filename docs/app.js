const WORKER_URL = "https://an-elena-speccheck.moonlightlabs.workers.dev";

const specJsonEl = document.getElementById("spec-json");
const specUrlEl = document.getElementById("spec-url");
const statusEl = document.getElementById("status-msg");
const resultsPanel = document.getElementById("results-panel");
const severityFilter = document.getElementById("severity-filter");

let lastFindings = [];

async function loadExample(kind) {
  statusEl.textContent = "Loading example...";
  try {
    const res = await fetch(`${WORKER_URL}/api/examples`);
    const data = await res.json();
    specJsonEl.value = JSON.stringify(data.examples[kind], null, 2);
    statusEl.textContent = `Loaded ${kind} example.`;
  } catch (err) {
    statusEl.textContent = `Error loading example: ${err.message}`;
  }
}

async function runAudit(payload) {
  statusEl.textContent = "Auditing...";
  try {
    const res = await fetch(`${WORKER_URL}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.ok) {
      statusEl.textContent = `Error: ${data.error}`;
      return;
    }
    renderResults(data);
    statusEl.textContent = "Audit complete.";
  } catch (err) {
    statusEl.textContent = `Request failed: ${err.message}`;
  }
}

function renderResults(data) {
  resultsPanel.classList.remove("hidden");
  document.getElementById("score-val").textContent = data.score;
  document.getElementById("grade-val").textContent = `Grade ${data.grade}`;
  document.getElementById("spec-title").textContent = data.spec_title;
  document.getElementById("spec-sub").textContent = `v${data.spec_version} · OpenAPI ${data.openapi_version} · ${data.operations_count} operation(s)`;

  const d = data.dimensions;
  setDim("err", d.error_handling);
  setDim("sec", d.schema_safety);
  setDim("erg", d.developer_ergonomics);
  setDim("con", d.consistency);

  lastFindings = data.findings;
  renderFindings();
}

function setDim(key, val) {
  document.getElementById(`val-${key}`).textContent = `${val}/25`;
  document.getElementById(`bar-${key}`).style.width = `${(val / 25) * 100}%`;
}

function renderFindings() {
  const filter = severityFilter.value;
  const list = filter === "all" ? lastFindings : lastFindings.filter((f) => f.severity === filter);
  document.getElementById("findings-count").textContent = list.length;
  const container = document.getElementById("findings-list");
  if (list.length === 0) {
    container.innerHTML = `<div class="finding" style="border-left-color: var(--good)">No findings for this filter. Clean contract!</div>`;
    return;
  }
  container.innerHTML = list
    .map(
      (f) => `
    <div class="finding ${f.severity}">
      <div class="finding-top">
        <span>${f.severity.toUpperCase()} · ${f.category}</span>
        <code>${f.path}</code>
      </div>
      <div class="finding-msg">${f.message}</div>
      <div class="finding-fix">Fix: ${f.fix}</div>
    </div>`
    )
    .join("");
}

document.getElementById("btn-clean").addEventListener("click", () => loadExample("clean"));
document.getElementById("btn-flawed").addEventListener("click", () => loadExample("flawed"));
document.getElementById("btn-audit").addEventListener("click", () => {
  try {
    const spec = JSON.parse(specJsonEl.value);
    runAudit({ spec });
  } catch {
    statusEl.textContent = "Invalid JSON in editor.";
  }
});
document.getElementById("btn-fetch").addEventListener("click", () => {
  const url = specUrlEl.value.trim();
  if (!url) return;
  runAudit({ url });
});
severityFilter.addEventListener("change", renderFindings);
