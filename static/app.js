(() => {
  "use strict";

  const state = {
    view: "studio",
    config: null,
    applications: [],
    statusFilter: "all",
    selectedFilename: null,
    lastSavedFilename: null,
    abortController: null,
    stepCount: 0,
    running: false,
  };

  const VIEW_META = {
    studio: {
      title: "Agent Studio",
      subtitle: "Run the autonomous loop to discover remote openings, evaluate fit, and draft honest letters.",
    },
    applications: {
      title: "Applications",
      subtitle: "Review, edit, copy, and track every draft saved locally in applications/.",
    },
    profile: {
      title: "Profile",
      subtitle: "Keep your public profile.md crisp and accurate—read live by read_profile().",
    },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(raw) {
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
    } catch {
      return null;
    }
  }

  function formatInlineMarkdown(text) {
    let html = escapeHtml(text);
    // Markdown links: [label](https://...)
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    // Bare URLs not already inside an href attribute
    html = html.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, prefix, url) => {
      const cleaned = url.replace(/[.,;!?]+$/, "");
      const trailing = url.slice(cleaned.length);
      return `${prefix}<a href="${cleaned}" target="_blank" rel="noopener noreferrer">${cleaned}</a>${trailing}`;
    });
    // Inline code
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    // Bold
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return html;
  }

  function renderMarkdown(md) {
    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inList = false;

    const closeList = () => {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        closeList();
        continue;
      }
      if (line.startsWith("### ")) {
        closeList();
        out.push(`<h3>${formatInlineMarkdown(line.slice(4))}</h3>`);
      } else if (line.startsWith("## ")) {
        closeList();
        out.push(`<h2>${formatInlineMarkdown(line.slice(3))}</h2>`);
      } else if (line.startsWith("# ")) {
        closeList();
        out.push(`<h1>${formatInlineMarkdown(line.slice(2))}</h1>`);
      } else if (/^[-*]\s+/.test(line)) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${formatInlineMarkdown(line.slice(2))}</li>`);
      } else {
        closeList();
        out.push(`<p>${formatInlineMarkdown(line)}</p>`);
      }
    }
    closeList();
    return out.join("") || "<p><em>Nothing to preview.</em></p>";
  }

  function toast(message, kind = "ok") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = message;
    $("toastContainer").appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function countWords(text) {
    const trimmed = String(text || "").trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }

  /* Theme */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("job-agent-theme", theme);
    $("themeIcon").textContent = theme === "dark" ? "☀" : "☾";
    $("themeLabel").textContent = theme === "dark" ? "Light mode" : "Dark mode";
  }

  function initTheme() {
    const saved = localStorage.getItem("job-agent-theme") || "dark";
    applyTheme(saved === "light" ? "light" : "dark");
    $("themeToggle").addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      applyTheme(current === "dark" ? "light" : "dark");
    });
  }

  /* Navigation */
  function switchView(view) {
    if (!VIEW_META[view]) return;
    state.view = view;
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    document.querySelectorAll(".view").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${view}`);
    });
    $("pageTitle").textContent = VIEW_META[view].title;
    $("pageSubtitle").textContent = VIEW_META[view].subtitle;
  }

  /* API loaders */
  async function loadConfig() {
    try {
      const res = await fetch("/api/config");
      const cfg = await res.json();
      state.config = cfg;

      $("configDot").className = `dot ${cfg.configured ? "ok" : "err"}`;
      $("configStatusText").textContent = cfg.configured ? `${cfg.provider} connected` : ".env not configured";
      $("sidebarModel").textContent = cfg.model;
      $("sidebarCountry").textContent = cfg.country;
      $("metricProvider").textContent = cfg.provider;
      $("metricModel").textContent = cfg.model;
      $("metricRegion").textContent = cfg.country;
      $("metricMaxSteps").textContent = cfg.max_steps;
      $("composerMaxSteps").textContent = cfg.max_steps;
    } catch {
      $("configDot").className = "dot err";
      $("configStatusText").textContent = "Server unreachable";
    }
  }

  async function loadApplications() {
    try {
      const res = await fetch("/api/applications");
      const data = await res.json();
      state.applications = Array.isArray(data.items) ? data.items : [];
      $("navDraftCount").textContent = state.applications.length;
      $("metricDrafts").textContent = state.applications.length;

      if (state.selectedFilename && !state.applications.some((a) => a.filename === state.selectedFilename)) {
        state.selectedFilename = null;
      }
      if (!state.selectedFilename && state.applications.length > 0) {
        state.selectedFilename = state.applications[0].filename;
      }

      renderRecentDraft();
      renderApplicationsList();
      renderEditor();
    } catch {
      toast("Could not load saved applications.", "err");
    }
  }

  async function loadProfile() {
    try {
      const res = await fetch("/api/profile");
      const data = await res.json();
      $("profileEditor").value = data.content || "";
      $("profilePreview").innerHTML = renderMarkdown(data.content || "");
    } catch {
      toast("Could not load profile.md.", "err");
    }
  }

  /* Studio: Recent draft */
  function renderRecentDraft() {
    const container = $("recentDraftContent");
    if (state.applications.length === 0) {
      container.className = "recent-draft-empty";
      container.textContent = "No drafts saved yet. Run the agent to create one.";
      return;
    }
    const latest = state.applications[0];
    container.className = "";
    container.innerHTML = `
      <div class="recent-card" data-open-file="${escapeHtml(latest.filename)}">
        <div class="recent-card-top">
          <span class="recent-card-title">${escapeHtml(latest.company)}</span>
          <span class="status-badge status-${escapeHtml(latest.status)}">${escapeHtml(latest.status)}</span>
        </div>
        <div class="recent-card-meta">${escapeHtml(latest.job)}${latest.date ? ` · ${escapeHtml(latest.date)}` : ""} · ${latest.word_count} words</div>
        <div class="recent-card-snippet">${escapeHtml(latest.letter.replace(/\s+/g, " ").trim())}</div>
      </div>
    `;
    const card = container.querySelector(".recent-card");
    if (card) {
      card.addEventListener("click", () => {
        state.selectedFilename = latest.filename;
        switchView("applications");
        renderApplicationsList();
        renderEditor();
      });
    }
  }

  /* Pipeline state */
  function resetPipeline() {
    ["read_profile", "search_jobs", "save_application", "final"].forEach((id) => {
      const node = $(`pipe-${id}`);
      if (node) node.classList.remove("active", "done");
    });
  }

  function setPipeState(toolName, status) {
    const node = $(`pipe-${toolName}`);
    if (!node) return;
    node.classList.remove("active", "done");
    if (status) node.classList.add(status);
  }

  function setRunState(mode, text) {
    const pill = $("runStatePill");
    pill.className = `pill pill-state ${mode}`;
    $("runStateText").textContent = text;
  }

  /* Trace UI */
  function createTraceCard(step, title, statusText, statusClass, bodyText = "") {
    const card = document.createElement("div");
    card.className = "trace-item";
    card.innerHTML = `
      <div class="trace-item-header">
        <span class="trace-step-badge">step ${escapeHtml(step)}</span>
        <span class="trace-title">${escapeHtml(title)}</span>
        <span class="trace-status ${statusClass}">${escapeHtml(statusText)}</span>
      </div>
      ${bodyText ? `<pre class="trace-pre">${escapeHtml(bodyText)}</pre>` : ""}
    `;
    $("traceTimeline").appendChild(card);
    return card;
  }

  function updateTraceCard(card, statusText, statusClass, bodyText) {
    const badge = card.querySelector(".trace-status");
    if (badge) {
      badge.textContent = statusText;
      badge.className = `trace-status ${statusClass}`;
    }
    if (bodyText !== undefined) {
      let pre = card.querySelector(".trace-pre");
      if (!pre) {
        pre = document.createElement("pre");
        pre.className = "trace-pre";
        card.appendChild(pre);
      }
      pre.textContent = bodyText;
    }
  }

  function formatArgs(args) {
    if (!args || typeof args !== "object") return "";
    const keys = Object.keys(args);
    if (keys.length === 0) return "args: {}";
    return Object.entries(args)
      .map(([k, v]) => {
        const val = typeof v === "string" ? v : JSON.stringify(v);
        const clipped = val.length > 200 ? val.slice(0, 200) + "..." : val;
        return `${k}: ${clipped}`;
      })
      .join("\n");
  }

  /* Streaming Agent Run */
  async function runAgent(e) {
    e.preventDefault();
    if (state.running) return;

    const question = $("questionInput").value.trim() || "Find one job that fits my profile and draft an application for it.";
    const maxSteps = state.config?.max_steps || 8;

    state.running = true;
    state.stepCount = 0;
    state.lastSavedFilename = null;
    state.abortController = new AbortController();

    $("runBtn").disabled = true;
    $("runBtnLabel").textContent = "Running...";
    $("stopBtn").classList.remove("hidden");
    $("traceEmpty").classList.add("hidden");
    $("traceTimeline").innerHTML = "";
    $("finalCard").classList.add("hidden");
    $("openSavedDraftBtn").classList.add("hidden");
    $("traceStepCounter").textContent = "0 steps";
    resetPipeline();
    setRunState("running", "Starting...");

    let activeToolCard = null;
    let activeToolName = null;

    const handleEvent = (event, data) => {
      if (event === "thinking") {
        state.stepCount = data.step || state.stepCount;
        $("traceStepCounter").textContent = `${state.stepCount} ${state.stepCount === 1 ? "step" : "steps"}`;
        setRunState("running", `Step ${data.step}/${data.max_steps}`);
      } else if (event === "tool_call") {
        activeToolName = data.name;
        setPipeState(data.name, "active");
        activeToolCard = createTraceCard(
          data.step,
          `${data.name}()`,
          "calling",
          "running",
          formatArgs(data.args)
        );
      } else if (event === "tool_result") {
        setPipeState(data.name, data.ok ? "done" : "");
        const summary = `${activeToolCard?.querySelector(".trace-pre")?.textContent || ""}\n\n→ ${data.preview}`.trim();
        if (activeToolCard && activeToolName === data.name) {
          updateTraceCard(
            activeToolCard,
            data.ok ? "done" : "error",
            data.ok ? "ok" : "err",
            summary
          );
        } else {
          createTraceCard(data.step, `${data.name}()`, data.ok ? "done" : "error", data.ok ? "ok" : "err", data.preview);
        }
        activeToolCard = null;
        activeToolName = null;
      } else if (event === "final") {
        setPipeState("final", "done");
        $("finalContent").innerHTML = renderMarkdown(data.content || "");
        $("finalCard").classList.remove("hidden");
        if (data.saved_application) {
          $("openSavedDraftBtn").classList.remove("hidden");
        }
      } else if (event === "error") {
        setRunState("error", "Error");
        createTraceCard(state.stepCount || 0, "Agent error", "error", "err", data.message || "Unexpected error.");
        toast(data.message || "Agent run failed.", "err");
      } else if (event === "done") {
        if (data.status === "ok") {
          setRunState("done", "Completed");
          toast(data.saved_application ? "Draft saved & tracker updated!" : "Agent finished.");
          loadApplications();
        } else if (data.status === "max_steps") {
          setRunState("error", "Max steps");
          toast("Stopped after reaching step limit.", "err");
        }
      }
    };

    try {
      const res = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, max_steps: maxSteps }),
        signal: state.abortController.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);

          let eventName = "message";
          const dataLines = [];
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length > 0) {
            try {
              handleEvent(eventName, JSON.parse(dataLines.join("\n")));
            } catch {
              // ignore malformed SSE packet
            }
          }
        }
      }
    } catch (err) {
      if (err.name === "AbortError") {
        setRunState("", "Stopped");
        toast("Run cancelled.");
      } else {
        setRunState("error", "Error");
        createTraceCard(state.stepCount || 0, "Connection error", "error", "err", err.message);
        toast(err.message, "err");
      }
    } finally {
      state.running = false;
      state.abortController = null;
      $("runBtn").disabled = false;
      $("runBtnLabel").textContent = "Run Agent";
      $("stopBtn").classList.add("hidden");
    }
  }

  /* Applications view */
  function getFilteredApps() {
    if (state.statusFilter === "all") return state.applications;
    return state.applications.filter((a) => a.status === state.statusFilter);
  }

  function renderApplicationsList() {
    const items = getFilteredApps();
    $("appsCountChip").textContent = `${items.length} ${items.length === 1 ? "item" : "items"}`;
    const list = $("appsList");

    if (items.length === 0) {
      list.innerHTML = `<div class="recent-draft-empty" style="padding:18px 4px;">No applications match this filter.</div>`;
      return;
    }

    list.innerHTML = items
      .map((item) => {
        const active = item.filename === state.selectedFilename ? "active" : "";
        return `
          <button type="button" class="app-row ${active}" data-filename="${escapeHtml(item.filename)}">
            <div class="app-row-top">
              <span class="app-row-company">${escapeHtml(item.company)}</span>
              <span class="status-badge status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
            </div>
            <div class="app-row-job">${escapeHtml(item.job)}</div>
            <div class="app-row-foot">
              <span>${escapeHtml(item.date || "Unscheduled")}</span>
              <span>${item.word_count} words</span>
            </div>
          </button>
        `;
      })
      .join("");

    list.querySelectorAll(".app-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedFilename = btn.dataset.filename;
        renderApplicationsList();
        renderEditor();
      });
    });
  }

  function updateWordPill(text) {
    const words = countWords(text);
    const pill = $("wordCountPill");
    pill.textContent = `${words} / 150 words`;
    pill.classList.toggle("over", words > 150);
  }

  function renderEditor() {
    const item = state.applications.find((a) => a.filename === state.selectedFilename);
    if (!item) {
      $("editorTitle").textContent = "Select an application";
      $("editorMeta").textContent = "Choose a row on the left to review or edit its draft letter.";
      $("editorJobLink").classList.add("hidden");
      $("editorEmpty").classList.remove("hidden");
      $("editorBody").classList.add("hidden");
      return;
    }

    $("editorTitle").textContent = `${item.company} — ${item.job}`;
    $("editorMeta").textContent = `applications/${item.filename}${item.date ? ` · saved ${item.date}` : ""}`;
    const validUrl = safeUrl(item.url);
    if (validUrl) {
      $("editorJobLink").href = validUrl;
      $("editorJobLink").classList.remove("hidden");
    } else {
      $("editorJobLink").classList.add("hidden");
    }

    $("statusSelect").value = item.status || "draft";
    $("letterEditor").value = item.letter || "";
    updateWordPill(item.letter || "");
    $("editorEmpty").classList.add("hidden");
    $("editorBody").classList.remove("hidden");
  }

  async function saveApplicationChanges() {
    if (!state.selectedFilename) return;
    const status = $("statusSelect").value;
    const letter = $("letterEditor").value;
    try {
      const res = await fetch(`/api/applications/${encodeURIComponent(state.selectedFilename)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, letter }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Save failed");
      state.applications = data.items || [];
      renderRecentDraft();
      renderApplicationsList();
      renderEditor();
      toast("Application draft saved.");
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function deleteSelectedApplication() {
    if (!state.selectedFilename) return;
    const target = state.selectedFilename;
    if (!window.confirm(`Delete applications/${target} and remove it from the tracker?`)) return;
    try {
      const res = await fetch(`/api/applications/${encodeURIComponent(target)}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      state.applications = data.items || [];
      state.selectedFilename = state.applications[0]?.filename || null;
      $("navDraftCount").textContent = state.applications.length;
      $("metricDrafts").textContent = state.applications.length;
      renderRecentDraft();
      renderApplicationsList();
      renderEditor();
      toast("Application deleted.");
    } catch (err) {
      toast(err.message, "err");
    }
  }

  /* Profile save */
  async function saveProfile() {
    const content = $("profileEditor").value;
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not save profile.");
      $("profilePreview").innerHTML = renderMarkdown(data.content || "");
      toast("profile.md updated!");
    } catch (err) {
      toast(err.message, "err");
    }
  }

  /* Bind events */
  function initEvents() {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    document.querySelectorAll(".preset-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("questionInput").value = chip.dataset.prompt || "";
        $("questionInput").focus();
      });
    });

    $("runForm").addEventListener("submit", runAgent);
    $("stopBtn").addEventListener("click", () => state.abortController?.abort());
    $("clearTraceBtn").addEventListener("click", () => {
      if (state.running) return;
      $("traceTimeline").innerHTML = "";
      $("finalCard").classList.add("hidden");
      $("traceEmpty").classList.remove("hidden");
      $("traceStepCounter").textContent = "0 steps";
      resetPipeline();
      setRunState("", "Idle");
    });

    $("jumpAppsBtn").addEventListener("click", () => switchView("applications"));
    $("openSavedDraftBtn").addEventListener("click", async () => {
      await loadApplications();
      if (state.applications.length > 0) {
        state.selectedFilename = state.applications[0].filename;
      }
      switchView("applications");
      renderApplicationsList();
      renderEditor();
    });

    $("statusFilters").querySelectorAll(".filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        state.statusFilter = pill.dataset.status;
        $("statusFilters").querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        renderApplicationsList();
      });
    });

    $("refreshAppsBtn").addEventListener("click", () => {
      loadApplications();
      toast("Tracker refreshed.");
    });

    $("letterEditor").addEventListener("input", (e) => updateWordPill(e.target.value));
    $("saveLetterBtn").addEventListener("click", saveApplicationChanges);
    $("copyLetterBtn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText($("letterEditor").value);
        toast("Letter copied to clipboard!");
      } catch {
        toast("Clipboard permission denied.", "err");
      }
    });
    $("deleteAppBtn").addEventListener("click", deleteSelectedApplication);

    $("profileEditor").addEventListener("input", (e) => {
      $("profilePreview").innerHTML = renderMarkdown(e.target.value);
    });
    $("saveProfileBtn").addEventListener("click", saveProfile);
  }

  /* Init */
  initTheme();
  initEvents();
  loadConfig();
  loadApplications();
  loadProfile();
})();
