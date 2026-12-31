/**
 * StudyFlow Main UI Controller
 * Renders Today, Habits, Habit Detail, Progress, and Settings views.
 */
(function () {
  "use strict";

  var S = window.StudySchedule;
  var Store = window.StudyStorage;

  var state = Store.loadLocal();
  var ui = {
    tab: "today", // today | habits | progress | settings | detail
    detailHabitId: null,
    detailMonth: null, // YYYY-MM
    habitFilter: "all", // all | daily | weekly | monthly | yearly | archived
    habitSearch: "",
    doneCollapsed: true,
    dragHabitId: null,
    notifiedToday: {} // key: habitId + ":" + dateStr
  };

  var confirmCallback = null;

  function uid(prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    var el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () {
      el.classList.add("hidden");
    }, 2600);
  }

  function updateSyncBadge(online, label) {
    var pill = document.getElementById("sync-status");
    var lbl = document.getElementById("sync-label");
    if (!pill || !lbl) return;
    pill.classList.toggle("offline", !online);
    lbl.textContent = label;
  }

  function persistState() {
    Store.saveLocal(state);
    Store.pushToServer(state, updateSyncBadge);
  }

  function applyTheme() {
    var pref = (state.profile && state.profile.settings && state.profile.settings.theme) || "light";
    var resolved = pref;
    if (pref === "system") {
      resolved = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    document.documentElement.setAttribute("data-theme", resolved);
  }

  function getWeekStart() {
    return state.profile && state.profile.settings && state.profile.settings.weekStartsOn === 0 ? 0 : 1;
  }

  function formatReadableDate(dateStr) {
    var d = S.parseDateStr(dateStr);
    return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  }

  function getGreeting() {
    var h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 17) return "Good afternoon";
    return "Good evening";
  }

  function formatScheduleLabel(habit) {
    if (habit.frequency === "daily") {
      if (habit.dailyMode === "alternate") return "Alternate days";
      if (habit.dailyMode === "weekdays" && Array.isArray(habit.weekdays) && habit.weekdays.length > 0) {
        var names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        return habit.weekdays.map(function (w) { return names[w]; }).join(", ");
      }
      return "Every day";
    }
    if (habit.frequency === "weekly") return (habit.targetCount || 1) + "x / week";
    if (habit.frequency === "monthly") return (habit.targetCount || 1) + "x / month";
    if (habit.frequency === "yearly") return (habit.targetCount || 1) + "x / year";
    return "Scheduled";
  }

  function formatTargetProgress(habit, checkIn) {
    var val = checkIn ? Number(checkIn.value || 0) : 0;
    if (habit.type === "count") return val + " / " + (habit.targetValue || 1);
    if (habit.type === "duration") return val + " / " + (habit.targetValue || 15) + " min";
    return "";
  }

  function setTab(tabName) {
    ui.tab = tabName;
    var activeNavTab = tabName === "detail" ? "habits" : tabName;
    document.querySelectorAll("[data-tab]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === activeNavTab);
    });
    render();
  }

  function openConfirm(title, message, onConfirm) {
    document.getElementById("confirm-modal-title").textContent = title;
    document.getElementById("confirm-modal-message").textContent = message;
    confirmCallback = onConfirm;
    document.getElementById("confirm-modal").classList.remove("hidden");
  }

  function closeConfirm() {
    confirmCallback = null;
    document.getElementById("confirm-modal").classList.add("hidden");
  }

  /* ======================== CHECK-IN MUTATIONS ======================== */

  function upsertCheckIn(habitId, dateStr, status, value, note, shielded) {
    var idx = state.checkIns.findIndex(function (ci) {
      return ci.habitId === habitId && ci.date === dateStr;
    });
    var existing = idx >= 0 ? state.checkIns[idx] : null;
    var next = {
      id: existing ? existing.id : uid("ci"),
      habitId: habitId,
      date: dateStr,
      status: status,
      value: value,
      note: note != null ? note : (existing ? existing.note : ""),
      shielded: Boolean(shielded)
    };
    if (idx >= 0) {
      state.checkIns[idx] = next;
    } else {
      state.checkIns.push(next);
    }
    persistState();
    render();
  }

  function removeCheckIn(habitId, dateStr) {
    state.checkIns = state.checkIns.filter(function (ci) {
      return !(ci.habitId === habitId && ci.date === dateStr);
    });
    persistState();
    render();
  }

  function toggleHabitToday(habit) {
    var today = S.getTodayStr();
    var existing = S.findCheckIn(state.checkIns, habit.id, today);
    if (existing && (existing.status === "completed" || existing.status === "skipped" || existing.status === "missed")) {
      removeCheckIn(habit.id, today);
      return;
    }
    var targetVal = habit.type === "boolean" ? 1 : Math.max(1, Number(habit.targetValue) || 1);
    upsertCheckIn(habit.id, today, "completed", targetVal, "", false);
  }

  function stepHabitValue(habit, delta) {
    var today = S.getTodayStr();
    var existing = S.findCheckIn(state.checkIns, habit.id, today);
    var currentVal = existing ? Number(existing.value || 0) : 0;
    var target = Math.max(1, Number(habit.targetValue) || 1);
    var step = habit.type === "duration" ? (delta > 0 ? 5 : -5) : delta;
    var nextVal = Math.max(0, currentVal + step);

    if (nextVal === 0) {
      removeCheckIn(habit.id, today);
      return;
    }
    var nextStatus = nextVal >= target ? "completed" : "pending";
    if (nextStatus === "pending") {
      // Save partial progress without marking full completion
      upsertCheckIn(habit.id, today, "partial", nextVal, existing ? existing.note : "", false);
    } else {
      upsertCheckIn(habit.id, today, "completed", nextVal, existing ? existing.note : "", false);
    }
  }

  /* ======================== RENDER: TODAY VIEW ======================== */

  function renderToday(container) {
    var today = S.getTodayStr();
    var weekStart = getWeekStart();
    var sortedHabits = state.habits.slice().sort(function (a, b) {
      return (a.order || 0) - (b.order || 0);
    });

    var dueHabits = sortedHabits.filter(function (h) {
      return S.isHabitDueOnDate(h, today);
    });

    var pendingHabits = [];
    var doneHabits = [];

    dueHabits.forEach(function (h) {
      var ci = S.findCheckIn(state.checkIns, h.id, today);
      var isFinished = ci && (ci.status === "completed" || ci.status === "skipped" || ci.status === "missed");
      if (isFinished) doneHabits.push({ habit: h, checkIn: ci });
      else pendingHabits.push({ habit: h, checkIn: ci });
    });

    var totalDue = dueHabits.length;
    var completedCount = dueHabits.filter(function (h) {
      var ci = S.findCheckIn(state.checkIns, h.id, today);
      return ci && ci.status === "completed";
    }).length;
    var pct = totalDue === 0 ? 0 : Math.round((completedCount / totalDue) * 100);

    var radius = 26;
    var circumference = 2 * Math.PI * radius;
    var offset = circumference - (pct / 100) * circumference;

    var overallStreak = S.getOverallStreak(state.habits, state.checkIns, today);
    var stats = S.computeXPAndBadges(state.habits, state.checkIns);
    var perfect = S.isPerfectDay(state.habits, state.checkIns, today);

    var html = [];
    html.push(
      '<div class="page-header">' +
        '<div>' +
          '<h1 class="page-title">' + getGreeting() + '</h1>' +
          '<p class="page-subtitle">' + escapeHtml(formatReadableDate(today)) + '</p>' +
        '</div>' +
        '<button class="btn btn-primary" id="new-habit-btn" type="button">+ New Habit</button>' +
      '</div>'
    );

    html.push(
      '<div class="card today-summary-card">' +
        '<div class="today-summary-left">' +
          '<div class="progress-ring-wrap">' +
            '<svg class="progress-ring-svg" width="64" height="64">' +
              '<circle class="progress-ring-bg" cx="32" cy="32" r="' + radius + '"></circle>' +
              '<circle class="progress-ring-fill" cx="32" cy="32" r="' + radius + '" stroke-dasharray="' + circumference + '" stroke-dashoffset="' + offset + '"></circle>' +
            '</svg>' +
            '<div class="progress-ring-text">' + pct + '%</div>' +
          '</div>' +
          '<div>' +
            '<strong>' + completedCount + ' of ' + totalDue + ' habits done</strong>' +
            '<div class="stat-chips">' +
              '<span class="chip chip-accent">Streak: ' + overallStreak + 'd</span>' +
              '<span class="chip chip-shield">Shields: ' + stats.availableShields + '</span>' +
              '<span class="chip">Lv.' + stats.level + ' (' + stats.xp + ' XP)</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );

    if (perfect) {
      html.push(
        '<div class="perfect-banner">' +
          '<span>Perfect Day — all scheduled daily study habits complete (+25 bonus XP).</span>' +
        '</div>'
      );
    }

    if (dueHabits.length === 0) {
      html.push(
        '<div class="empty-state">' +
          '<h3>No habits scheduled for today</h3>' +
          '<p class="muted-text">Create your first habit, such as "Solve 2 DSA problems."</p>' +
          '<div style="margin-top:14px;">' +
            '<button class="btn btn-primary" id="empty-new-habit-btn" type="button">Create Habit</button>' +
          '</div>' +
        '</div>'
      );
      container.innerHTML = html.join("");
      bindTodayEvents(container);
      return;
    }

    var groups = [
      { key: "wholeday", label: "Whole Day" },
      { key: "morning", label: "Morning" },
      { key: "afternoon", label: "Afternoon" },
      { key: "evening", label: "Evening" }
    ];

    groups.forEach(function (grp) {
      var items = pendingHabits.filter(function (item) {
        return (item.habit.timeOfDay || "wholeday") === grp.key;
      });
      if (items.length === 0) return;

      html.push('<div class="time-section">');
      html.push(
        '<div class="section-header-row">' +
          '<h2 class="section-title">' + grp.label + '</h2>' +
          '<span class="section-count">' + items.length + '</span>' +
        '</div>'
      );
      html.push('<div class="habit-group">');
      items.forEach(function (item) {
        html.push(renderTodayRow(item.habit, item.checkIn, today, weekStart, false));
      });
      html.push('</div></div>');
    });

    if (doneHabits.length > 0) {
      html.push('<div>');
      html.push(
        '<button class="done-toggle" id="toggle-done-btn" type="button">' +
          '<span>Done (' + doneHabits.length + ')</span>' +
          '<span>' + (ui.doneCollapsed ? 'Show' : 'Hide') + '</span>' +
        '</button>'
      );
      if (!ui.doneCollapsed) {
        html.push('<div class="habit-group" style="margin-top:8px;">');
        doneHabits.forEach(function (item) {
          html.push(renderTodayRow(item.habit, item.checkIn, today, weekStart, true));
        });
        html.push('</div>');
      }
      html.push('</div>');
    }

    container.innerHTML = html.join("");
    bindTodayEvents(container);
  }

  function formatTimeOfDay(val) {
    if (val === "wholeday") return "Whole Day";
    if (val === "afternoon") return "Afternoon";
    if (val === "evening") return "Evening";
    return "Morning";
  }

  function renderTodayRow(habit, ci, today, weekStart, isDone) {
    var streak = S.getHabitStreak(habit, state.checkIns, today, weekStart);
    var period = habit.frequency !== "daily" ? S.getPeriodProgress(habit, state.checkIns, today, weekStart) : null;
    var statusClass = "";
    var checkSymbol = "";
    if (ci) {
      if (ci.status === "completed") {
        statusClass = "checked";
        checkSymbol = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      } else if (ci.status === "skipped") {
        statusClass = "skipped";
        checkSymbol = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
      } else if (ci.status === "missed") {
        statusClass = "missed";
        checkSymbol = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      }
    }

    var metaParts = [];
    metaParts.push('<span class="meta-pill">' + escapeHtml(formatScheduleLabel(habit)) + '</span>');
    if (habit.isAvoidance) metaParts.push('<span class="chip chip-warn">Avoid</span>');
    if (period) {
      metaParts.push('<span>Period: ' + period.completedCount + '/' + period.required + '</span>');
    }
    metaParts.push('<span>Streak: ' + streak.currentStreak + 'd</span>');
    if (ci && ci.note) metaParts.push('<span>Note: "' + escapeHtml(ci.note) + '"</span>');

    var stepperHtml = "";
    var subProgressHtml = "";
    if (habit.type === "count" || habit.type === "duration") {
      var curVal = ci ? Number(ci.value || 0) : 0;
      var tgtVal = Math.max(1, Number(habit.targetValue) || 1);
      var subPct = Math.min(100, Math.round((curVal / tgtVal) * 100));
      subProgressHtml = '<div class="mini-progress-track"><div class="mini-progress-fill" style="width:' + subPct + '%"></div></div>';
      stepperHtml =
        '<div class="stepper">' +
          '<button type="button" data-step="-1" data-habit-id="' + habit.id + '" aria-label="Decrease">-</button>' +
          '<span>' + escapeHtml(formatTargetProgress(habit, ci)) + '</span>' +
          '<button type="button" data-step="1" data-habit-id="' + habit.id + '" aria-label="Increase">+</button>' +
        '</div>';
    }

    return (
      '<div class="habit-row ' + (isDone ? "is-done" : "") + '" draggable="true" data-habit-row="' + habit.id + '">' +
        '<span class="drag-handle" title="Drag to reorder" aria-hidden="true">' +
          '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="5" cy="3" r="1.3"/><circle cx="11" cy="3" r="1.3"/><circle cx="5" cy="8" r="1.3"/><circle cx="11" cy="8" r="1.3"/><circle cx="5" cy="13" r="1.3"/><circle cx="11" cy="13" r="1.3"/></svg>' +
        '</span>' +
        '<button class="check-btn ' + statusClass + '" type="button" data-toggle-habit="' + habit.id + '" aria-label="Toggle ' + escapeHtml(habit.name) + '">' + checkSymbol + '</button>' +
        '<div class="habit-main">' +
          '<div class="habit-title-line">' +
            '<span class="habit-name" data-open-detail="' + habit.id + '">' + escapeHtml(habit.name) + '</span>' +
          '</div>' +
          '<div class="habit-meta">' + metaParts.join("") + '</div>' +
          subProgressHtml +
        '</div>' +
        '<div class="habit-actions">' +
          stepperHtml +
          '<button class="icon-btn" type="button" data-open-checkin="' + habit.id + '" title="Log status or note">' +
            '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>' +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function bindTodayEvents(container) {
    var newBtn = container.querySelector("#new-habit-btn") || container.querySelector("#empty-new-habit-btn");
    if (newBtn) newBtn.addEventListener("click", function () { openHabitModal(null); });
    var emptyBtn = container.querySelector("#empty-new-habit-btn");
    if (emptyBtn && emptyBtn !== newBtn) emptyBtn.addEventListener("click", function () { openHabitModal(null); });

    var doneBtn = container.querySelector("#toggle-done-btn");
    if (doneBtn) {
      doneBtn.addEventListener("click", function () {
        ui.doneCollapsed = !ui.doneCollapsed;
        render();
      });
    }

    container.querySelectorAll("[data-toggle-habit]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var h = findHabit(btn.getAttribute("data-toggle-habit"));
        if (h) toggleHabitToday(h);
      });
    });

    container.querySelectorAll("[data-step]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var h = findHabit(btn.getAttribute("data-habit-id"));
        var delta = Number(btn.getAttribute("data-step"));
        if (h) stepHabitValue(h, delta);
      });
    });

    container.querySelectorAll("[data-open-checkin]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        openCheckInModal(btn.getAttribute("data-open-checkin"), S.getTodayStr());
      });
    });

    container.querySelectorAll("[data-open-detail]").forEach(function (el) {
      el.addEventListener("click", function () {
        openHabitDetail(el.getAttribute("data-open-detail"));
      });
    });

    // Drag and drop reordering
    container.querySelectorAll("[data-habit-row]").forEach(function (row) {
      row.addEventListener("dragstart", function () {
        ui.dragHabitId = row.getAttribute("data-habit-row");
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", function () {
        ui.dragHabitId = null;
        row.classList.remove("dragging");
      });
      row.addEventListener("dragover", function (e) {
        e.preventDefault();
      });
      row.addEventListener("drop", function (e) {
        e.preventDefault();
        var targetId = row.getAttribute("data-habit-row");
        if (!ui.dragHabitId || ui.dragHabitId === targetId) return;
        reorderHabits(ui.dragHabitId, targetId);
      });
    });
  }

  function reorderHabits(sourceId, targetId) {
    var sorted = state.habits.slice().sort(function (a, b) {
      return (a.order || 0) - (b.order || 0);
    });
    var fromIdx = sorted.findIndex(function (h) { return h.id === sourceId; });
    var toIdx = sorted.findIndex(function (h) { return h.id === targetId; });
    if (fromIdx < 0 || toIdx < 0) return;
    var moved = sorted.splice(fromIdx, 1)[0];
    sorted.splice(toIdx, 0, moved);
    sorted.forEach(function (h, i) { h.order = i; });
    state.habits = sorted;
    persistState();
    render();
  }

  /* ======================== RENDER: HABITS VIEW ======================== */

  function renderHabits(container) {
    var today = S.getTodayStr();
    var weekStart = getWeekStart();
    var filter = ui.habitFilter;
    var query = ui.habitSearch.trim().toLowerCase();

    var filtered = state.habits.filter(function (h) {
      if (filter === "archived") {
        if (h.status !== "archived") return false;
      } else {
        if (h.status === "archived") return false;
        if (filter !== "all" && h.frequency !== filter) return false;
      }
      if (query && h.name.toLowerCase().indexOf(query) === -1) return false;
      return true;
    }).sort(function (a, b) { return (a.order || 0) - (b.order || 0); });

    var tabs = [
      { id: "all", label: "All" },
      { id: "daily", label: "Daily" },
      { id: "weekly", label: "Weekly" },
      { id: "monthly", label: "Monthly" },
      { id: "yearly", label: "Yearly" },
      { id: "archived", label: "Archived" }
    ];

    var html = [];
    html.push(
      '<div class="page-header">' +
        '<div>' +
          '<h1 class="page-title">Habits</h1>' +
          '<p class="page-subtitle">Manage your study schedule across daily, weekly, monthly, and yearly targets.</p>' +
        '</div>' +
        '<button class="btn btn-primary" id="habits-new-btn" type="button">+ New Habit</button>' +
      '</div>'
    );

    html.push(
      '<div class="toolbar">' +
        '<div class="tabs">' +
          tabs.map(function (t) {
            return '<button class="tab-btn ' + (filter === t.id ? "active" : "") + '" data-filter="' + t.id + '" type="button">' + t.label + '</button>';
          }).join("") +
        '</div>' +
        '<input class="search-input" id="habit-search-input" type="search" placeholder="Search habits..." value="' + escapeHtml(ui.habitSearch) + '" />' +
      '</div>'
    );

    if (filtered.length === 0) {
      html.push(
        '<div class="empty-state">' +
          '<h3>' + (state.habits.length === 0 ? "No habits yet" : "No matching habits") + '</h3>' +
          '<p class="muted-text">Create your first habit, such as "Solve 2 DSA problems."</p>' +
          '<div style="margin-top:14px;">' +
            '<button class="btn btn-primary" id="habits-empty-new-btn" type="button">New Habit</button>' +
          '</div>' +
        '</div>'
      );
    } else {
      html.push('<div class="habits-grid">');
      filtered.forEach(function (h) {
        var streak = S.getHabitStreak(h, state.checkIns, today, weekStart);
        var rate = S.getCompletionRate(h, state.checkIns, S.addDays(today, -29), today, weekStart);
        var statusChip = h.status === "paused"
          ? '<span class="chip chip-warn">Paused</span>'
          : (h.status === "archived" ? '<span class="chip">Archived</span>' : '');

        html.push(
          '<div class="habit-card">' +
            '<div class="habit-card-header">' +
              '<div>' +
                '<div class="habit-name" data-open-detail="' + h.id + '">' + escapeHtml(h.name) + '</div>' +
                '<div class="hint">' + escapeHtml(formatScheduleLabel(h)) + ' &bull; ' + escapeHtml(formatTimeOfDay(h.timeOfDay)) + (h.isAvoidance ? " &bull; Avoid" : "") + '</div>' +
              '</div>' +
              statusChip +
            '</div>' +
            (h.description ? '<p class="muted-text">' + escapeHtml(h.description) + '</p>' : '') +
            '<div class="stat-chips">' +
              '<span class="chip chip-accent">Streak: ' + streak.currentStreak + '</span>' +
              '<span class="chip">30d Rate: ' + rate + '%</span>' +
            '</div>' +
            '<div class="habit-card-actions">' +
              '<button class="btn btn-secondary btn-sm" data-open-detail="' + h.id + '" type="button">Details</button>' +
              '<button class="btn btn-secondary btn-sm" data-edit-habit="' + h.id + '" type="button">Edit</button>' +
              (h.status !== "archived"
                ? '<button class="btn btn-secondary btn-sm" data-pause-habit="' + h.id + '" type="button">' + (h.status === "paused" ? "Resume" : "Pause") + '</button>'
                : '') +
              '<button class="btn btn-secondary btn-sm" data-archive-habit="' + h.id + '" type="button">' + (h.status === "archived" ? "Restore" : "Archive") + '</button>' +
              '<button class="btn btn-secondary btn-sm" data-delete-habit="' + h.id + '" type="button">Delete</button>' +
            '</div>' +
          '</div>'
        );
      });
      html.push('</div>');
    }

    container.innerHTML = html.join("");

    var newBtn = container.querySelector("#habits-new-btn");
    if (newBtn) newBtn.addEventListener("click", function () { openHabitModal(null); });
    var emptyBtn = container.querySelector("#habits-empty-new-btn");
    if (emptyBtn) emptyBtn.addEventListener("click", function () { openHabitModal(null); });

    container.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        ui.habitFilter = btn.getAttribute("data-filter");
        render();
      });
    });

    var searchEl = container.querySelector("#habit-search-input");
    if (searchEl) {
      searchEl.addEventListener("input", function () {
        ui.habitSearch = searchEl.value;
        render();
      });
    }

    bindHabitActionButtons(container);
  }

  function bindHabitActionButtons(container) {
    container.querySelectorAll("[data-open-detail]").forEach(function (el) {
      el.addEventListener("click", function () { openHabitDetail(el.getAttribute("data-open-detail")); });
    });

    container.querySelectorAll("[data-edit-habit]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        openHabitModal(findHabit(btn.getAttribute("data-edit-habit")));
      });
    });

    container.querySelectorAll("[data-pause-habit]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var h = findHabit(btn.getAttribute("data-pause-habit"));
        if (!h) return;
        h.status = h.status === "paused" ? "active" : "paused";
        persistState();
        render();
        showToast(h.status === "paused" ? "Habit paused without breaking history." : "Habit resumed.");
      });
    });

    container.querySelectorAll("[data-archive-habit]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var h = findHabit(btn.getAttribute("data-archive-habit"));
        if (!h) return;
        h.status = h.status === "archived" ? "active" : "archived";
        persistState();
        render();
        showToast(h.status === "archived" ? "Habit archived." : "Habit restored.");
      });
    });

    container.querySelectorAll("[data-delete-habit]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var h = findHabit(btn.getAttribute("data-delete-habit"));
        if (!h) return;
        openConfirm("Delete Habit", 'Delete "' + h.name + '" and all of its check-ins permanently?', function () {
          state.habits = state.habits.filter(function (x) { return x.id !== h.id; });
          state.checkIns = state.checkIns.filter(function (ci) { return ci.habitId !== h.id; });
          if (ui.tab === "detail" && ui.detailHabitId === h.id) {
            ui.tab = "habits";
          }
          persistState();
          render();
          showToast("Habit deleted.");
        });
      });
    });
  }

  /* ======================== RENDER: HABIT DETAIL VIEW ======================== */

  function openHabitDetail(habitId) {
    ui.detailHabitId = habitId;
    ui.detailMonth = S.getTodayStr().slice(0, 7);
    ui.tab = "detail";
    render();
  }

  function renderHabitDetail(container) {
    var habit = findHabit(ui.detailHabitId);
    if (!habit) {
      setTab("habits");
      return;
    }

    var today = S.getTodayStr();
    var weekStart = getWeekStart();
    var streak = S.getHabitStreak(habit, state.checkIns, today, weekStart);
    var rate30 = S.getCompletionRate(habit, state.checkIns, S.addDays(today, -29), today, weekStart);
    var habitCheckIns = state.checkIns.filter(function (ci) { return ci.habitId === habit.id; });
    var totalCompleted = habitCheckIns.filter(function (ci) { return ci.status === "completed"; }).length;
    var xpStats = S.computeXPAndBadges(state.habits, state.checkIns);

    var monthKey = ui.detailMonth || today.slice(0, 7);
    var parts = monthKey.split("-");
    var year = Number(parts[0]);
    var monthIndex = Number(parts[1]) - 1;
    var firstDay = new Date(year, monthIndex, 1);
    var daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    var monthLabel = firstDay.toLocaleDateString(undefined, { month: "long", year: "numeric" });

    var startOffset = (firstDay.getDay() - weekStart + 7) % 7;
    var heads = weekStart === 1
      ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    var calCells = [];
    heads.forEach(function (hd) {
      calCells.push('<div class="month-cal-head">' + hd + '</div>');
    });
    for (var i = 0; i < startOffset; i++) {
      calCells.push('<div class="month-cal-day empty"></div>');
    }
    for (var d = 1; d <= daysInMonth; d++) {
      var ds = year + "-" + String(monthIndex + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      var ci = S.findCheckIn(state.checkIns, habit.id, ds);
      var cls = "";
      if (ci) {
        if (ci.shielded) cls = "status-shielded";
        else if (ci.status === "completed") cls = "status-completed";
        else if (ci.status === "skipped") cls = "status-skipped";
        else if (ci.status === "missed") cls = "status-missed";
      }
      calCells.push(
        '<button type="button" class="month-cal-day ' + cls + '" data-cal-date="' + ds + '" title="' + ds + '">' + d + '</button>'
      );
    }

    var recent = habitCheckIns.slice().sort(function (a, b) {
      return b.date.localeCompare(a.date);
    }).slice(0, 12);

    var html = [];
    html.push(
      '<div class="page-header">' +
        '<div>' +
          '<button class="btn btn-secondary btn-sm" id="detail-back-btn" type="button" style="margin-bottom:8px;">&larr; Back to Habits</button>' +
          '<h1 class="page-title">' + escapeHtml(habit.name) + '</h1>' +
          '<p class="page-subtitle">' + escapeHtml(formatScheduleLabel(habit)) + (habit.description ? " &bull; " + escapeHtml(habit.description) : "") + '</p>' +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
          '<button class="btn btn-secondary btn-sm" data-edit-habit="' + habit.id + '" type="button">Edit</button>' +
          '<button class="btn btn-secondary btn-sm" data-pause-habit="' + habit.id + '" type="button">' + (habit.status === "paused" ? "Resume" : "Pause") + '</button>' +
          '<button class="btn btn-secondary btn-sm" data-archive-habit="' + habit.id + '" type="button">' + (habit.status === "archived" ? "Restore" : "Archive") + '</button>' +
          '<button class="btn btn-danger btn-sm" data-delete-habit="' + habit.id + '" type="button">Delete</button>' +
        '</div>' +
      '</div>'
    );

    html.push(
      '<div class="kpi-grid">' +
        '<div class="card card-compact"><div class="kpi-value">' + streak.currentStreak + '</div><div class="kpi-label">Current Streak</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + streak.bestStreak + '</div><div class="kpi-label">Best Streak</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + rate30 + '%</div><div class="kpi-label">30-Day Completion</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + totalCompleted + '</div><div class="kpi-label">Total Check-Ins</div></div>' +
      '</div>'
    );

    html.push(
      '<div class="card">' +
        '<div class="page-header" style="margin-bottom:12px;">' +
          '<strong>' + escapeHtml(monthLabel) + '</strong>' +
          '<div style="display:flex;gap:6px;">' +
            '<button class="btn btn-secondary btn-sm" id="prev-month-btn" type="button">&lsaquo; Prev</button>' +
            '<button class="btn btn-secondary btn-sm" id="next-month-btn" type="button">Next &rsaquo;</button>' +
          '</div>' +
        '</div>' +
        '<div class="month-cal-grid">' + calCells.join("") + '</div>' +
        '<div class="stat-chips" style="margin-top:12px;">' +
          '<span class="chip chip-success">Completed</span>' +
          '<span class="chip chip-warn">Skipped</span>' +
          '<span class="chip" style="background:var(--danger-soft);color:var(--danger);">Missed</span>' +
          '<span class="chip chip-shield">Shielded (' + xpStats.availableShields + ' available)</span>' +
        '</div>' +
      '</div>'
    );

    html.push('<div class="card"><h2 class="section-title">Recent Check-Ins & Notes</h2>');
    if (recent.length === 0) {
      html.push('<p class="muted-text">No check-ins logged for this habit yet. Click any day on the calendar to log one.</p>');
    } else {
      recent.forEach(function (ci) {
        var shieldBtn = (ci.status === "missed" && !ci.shielded && xpStats.availableShields > 0)
          ? '<button class="btn btn-secondary btn-sm" data-use-shield="' + ci.date + '" type="button">Use Shield</button>'
          : '';
        html.push(
          '<div class="reward-row">' +
            '<div>' +
              '<strong>' + ci.date + '</strong> &bull; <span>' + (ci.shielded ? "Shielded" : ci.status) + '</span>' +
              (ci.note ? '<div class="hint">' + escapeHtml(ci.note) + '</div>' : '') +
            '</div>' +
            '<div style="display:flex;gap:6px;">' +
              shieldBtn +
              '<button class="btn btn-secondary btn-sm" data-cal-date="' + ci.date + '" type="button">Edit</button>' +
            '</div>' +
          '</div>'
        );
      });
    }
    html.push('</div>');

    container.innerHTML = html.join("");

    container.querySelector("#detail-back-btn").addEventListener("click", function () { setTab("habits"); });
    container.querySelector("#prev-month-btn").addEventListener("click", function () {
      var prev = new Date(year, monthIndex - 1, 1);
      ui.detailMonth = prev.getFullYear() + "-" + String(prev.getMonth() + 1).padStart(2, "0");
      render();
    });
    container.querySelector("#next-month-btn").addEventListener("click", function () {
      var next = new Date(year, monthIndex + 1, 1);
      ui.detailMonth = next.getFullYear() + "-" + String(next.getMonth() + 1).padStart(2, "0");
      render();
    });

    container.querySelectorAll("[data-cal-date]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        openCheckInModal(habit.id, btn.getAttribute("data-cal-date"));
      });
    });

    container.querySelectorAll("[data-use-shield]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var date = btn.getAttribute("data-use-shield");
        var ci = S.findCheckIn(state.checkIns, habit.id, date);
        if (ci) {
          upsertCheckIn(habit.id, date, ci.status, ci.value, ci.note || "Protected by Streak Shield", true);
          showToast("Streak Shield applied to " + date + ".");
        }
      });
    });

    bindHabitActionButtons(container);
  }

  /* ======================== SVG CHART HELPERS ======================== */

  function buildDonutChartHTML(slices, centerValue, centerLabel, emptyMessage) {
    var total = slices.reduce(function (sum, item) { return sum + item.value; }, 0);
    if (total === 0) {
      return '<div class="chart-empty">' + escapeHtml(emptyMessage || "No data yet") + '</div>';
    }

    var r = 52;
    var cx = 70;
    var cy = 70;
    var circ = 2 * Math.PI * r;
    var offsetAcc = 0;

    var circles = slices.map(function (sl) {
      if (sl.value <= 0) return "";
      var segLen = (sl.value / total) * circ;
      var dashArray = segLen + " " + (circ - segLen);
      var dashOffset = -offsetAcc;
      offsetAcc += segLen;
      var pct = Math.round((sl.value / total) * 100);
      return (
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="' + sl.color + '" stroke-width="18" ' +
        'stroke-dasharray="' + dashArray + '" stroke-dashoffset="' + dashOffset + '">' +
          '<title>' + escapeHtml(sl.label) + ': ' + sl.value + ' (' + pct + '%)</title>' +
        '</circle>'
      );
    }).join("");

    var legend = slices.map(function (sl) {
      var pct = Math.round((sl.value / total) * 100);
      return (
        '<div class="legend-item">' +
          '<span class="legend-left">' +
            '<span class="legend-dot" style="background:' + sl.color + '"></span>' +
            '<span>' + escapeHtml(sl.label) + '</span>' +
          '</span>' +
          '<span class="legend-val">' + sl.value + ' <span class="hint">(' + pct + '%)</span></span>' +
        '</div>'
      );
    }).join("");

    return (
      '<div class="donut-layout">' +
        '<div class="donut-wrap">' +
          '<svg class="donut-svg" viewBox="0 0 140 140" width="140" height="140">' +
            '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="var(--surface-muted)" stroke-width="18"></circle>' +
            circles +
          '</svg>' +
          '<div class="donut-center">' +
            '<div class="donut-center-val">' + escapeHtml(String(centerValue)) + '</div>' +
            '<div class="donut-center-lbl">' + escapeHtml(centerLabel) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="chart-legend">' + legend + '</div>' +
      '</div>'
    );
  }

  function buildTrendLineSVG(points) {
    if (!points || points.length === 0) {
      return '<div class="chart-empty">No trend data yet</div>';
    }
    var w = 520;
    var h = 150;
    var padX = 24;
    var padTop = 16;
    var padBottom = 26;
    var innerW = w - padX * 2;
    var innerH = h - padTop - padBottom;

    var coords = points.map(function (pt, idx) {
      var x = points.length === 1 ? padX + innerW / 2 : padX + (idx / (points.length - 1)) * innerW;
      var y = padTop + innerH - (Math.max(0, Math.min(100, pt.pct)) / 100) * innerH;
      return { x: x, y: y, label: pt.label, pct: pt.pct, date: pt.date };
    });

    var linePts = coords.map(function (c) { return c.x.toFixed(1) + "," + c.y.toFixed(1); }).join(" ");
    var areaPts =
      coords[0].x.toFixed(1) + "," + (padTop + innerH) + " " +
      linePts + " " +
      coords[coords.length - 1].x.toFixed(1) + "," + (padTop + innerH);

    var gridLines = [0, 50, 100].map(function (val) {
      var gy = padTop + innerH - (val / 100) * innerH;
      return (
        '<line x1="' + padX + '" y1="' + gy + '" x2="' + (w - padX) + '" y2="' + gy + '" stroke="var(--border)" stroke-dasharray="3 3" />' +
        '<text x="2" y="' + (gy + 3) + '" font-size="9" fill="var(--text-soft)">' + val + '%</text>'
      );
    }).join("");

    var dots = coords.map(function (c, i) {
      var showLbl = i === 0 || i === coords.length - 1 || i === Math.floor(coords.length / 2);
      return (
        '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="3.6" fill="var(--surface)" stroke="var(--accent)" stroke-width="2">' +
          '<title>' + escapeHtml(c.date) + ': ' + c.pct + '%</title>' +
        '</circle>' +
        (showLbl ? '<text x="' + c.x.toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="9.5" fill="var(--text-soft)">' + escapeHtml(c.label) + '</text>' : '')
      );
    }).join("");

    return (
      '<svg class="line-chart-svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
        '<defs>' +
          '<linearGradient id="sfAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28" />' +
            '<stop offset="100%" stop-color="var(--accent)" stop-opacity="0.02" />' +
          '</linearGradient>' +
        '</defs>' +
        gridLines +
        '<polygon points="' + areaPts + '" fill="url(#sfAreaGrad)" />' +
        '<polyline points="' + linePts + '" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />' +
        dots +
      '</svg>'
    );
  }

  /* ======================== RENDER: PROGRESS VIEW ======================== */

  function renderProgress(container) {
    var today = S.getTodayStr();
    var weekStart = getWeekStart();
    var weekBounds = S.getPeriodBounds("weekly", today, weekStart);

    // Compute this week's completion percentage across active daily habits
    var weekDue = 0;
    var weekDone = 0;
    for (var offset = 0; offset < 7; offset++) {
      var d = S.addDays(weekBounds.start, offset);
      if (d > today) break;
      state.habits.forEach(function (h) {
        if (h.frequency === "daily" && S.isHabitDueOnDate(h, d)) {
          var ci = S.findCheckIn(state.checkIns, h.id, d);
          if (ci && ci.status === "skipped") return;
          weekDue += 1;
          if (ci && ci.status === "completed") weekDone += 1;
        }
      });
    }
    var weekPct = weekDue === 0 ? 0 : Math.round((weekDone / weekDue) * 100);

    // 14-day daily completion trend line points
    var trendPoints = [];
    for (var t = 13; t >= 0; t--) {
      var td = S.addDays(today, -t);
      var tDue = 0;
      var tDone = 0;
      state.habits.forEach(function (h) {
        if (S.isHabitDueOnDate(h, td)) {
          var ci = S.findCheckIn(state.checkIns, h.id, td);
          if (ci && ci.status === "skipped") return;
          tDue += 1;
          if (ci && ci.status === "completed") tDone += 1;
        }
      });
      var dtObj = S.parseDateStr(td);
      trendPoints.push({
        date: td,
        label: dtObj.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        pct: tDue === 0 ? 0 : Math.round((tDone / tDue) * 100)
      });
    }

    // Weekday breakdown (last 28 days)
    var weekdayTotals = [0, 0, 0, 0, 0, 0, 0];
    var weekdayDone = [0, 0, 0, 0, 0, 0, 0];
    for (var i = 0; i < 28; i++) {
      var wdDate = S.addDays(today, -i);
      var dow = S.parseDateStr(wdDate).getDay();
      state.habits.forEach(function (h) {
        if (h.frequency === "daily" && S.isHabitDueOnDate(h, wdDate)) {
          var ci = S.findCheckIn(state.checkIns, h.id, wdDate);
          if (ci && ci.status === "skipped") return;
          weekdayTotals[dow] += 1;
          if (ci && ci.status === "completed") weekdayDone[dow] += 1;
        }
      });
    }
    var orderedDays = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
    var dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    // 12-week heatmap (84 days)
    var startHeat = S.addDays(today, -83);
    var heatCells = [];
    for (var k = 0; k < 84; k++) {
      var hd = S.addDays(startHeat, k);
      var due = 0;
      var done = 0;
      state.habits.forEach(function (h) {
        if (S.isHabitDueOnDate(h, hd)) {
          due += 1;
          var ci = S.findCheckIn(state.checkIns, h.id, hd);
          if (ci && ci.status === "completed") done += 1;
        }
      });
      var ratio = due === 0 ? 0 : done / due;
      var lvl = 0;
      if (done > 0) {
        if (ratio >= 0.99) lvl = 4;
        else if (ratio >= 0.66) lvl = 3;
        else if (ratio >= 0.33) lvl = 2;
        else lvl = 1;
      }
      heatCells.push('<div class="heat-cell" data-level="' + lvl + '" title="' + hd + ': ' + done + '/' + due + ' completed"></div>');
    }

    // Monthly trend (last 6 months)
    var now = S.parseDateStr(today);
    var monthBars = [];
    for (var m = 5; m >= 0; m--) {
      var md = new Date(now.getFullYear(), now.getMonth() - m, 1);
      var mStart = S.toDateStr(md);
      var mEnd = S.toDateStr(new Date(md.getFullYear(), md.getMonth() + 1, 0));
      if (mEnd > today) mEnd = today;
      var mDue = 0;
      var mDone = 0;
      if (mStart <= mEnd) {
        var span = S.diffDays(mStart, mEnd);
        for (var s = 0; s <= span; s++) {
          var ds = S.addDays(mStart, s);
          state.habits.forEach(function (h) {
            if (h.frequency === "daily" && S.isHabitDueOnDate(h, ds)) {
              var ci = S.findCheckIn(state.checkIns, h.id, ds);
              if (ci && ci.status === "skipped") return;
              mDue += 1;
              if (ci && ci.status === "completed") mDone += 1;
            }
          });
        }
      }
      var mPct = mDue === 0 ? 0 : Math.round((mDone / mDue) * 100);
      monthBars.push({
        label: md.toLocaleDateString(undefined, { month: "short" }),
        pct: mPct
      });
    }

    // Check-In Status Pie Chart (All Check-Ins)
    var statusCounts = { completed: 0, skipped: 0, missed: 0, shielded: 0 };
    state.checkIns.forEach(function (ci) {
      if (ci.shielded) statusCounts.shielded += 1;
      else if (ci.status === "completed") statusCounts.completed += 1;
      else if (ci.status === "skipped") statusCounts.skipped += 1;
      else if (ci.status === "missed") statusCounts.missed += 1;
    });
    var statusSlices = [
      { label: "Completed", value: statusCounts.completed, color: "#16a34a" },
      { label: "Skipped", value: statusCounts.skipped, color: "#d97706" },
      { label: "Missed", value: statusCounts.missed, color: "#dc2626" },
      { label: "Shielded", value: statusCounts.shielded, color: "#0284c7" }
    ];

    // Time-of-Day Distribution Pie Chart (Active Habits)
    var todCounts = { wholeday: 0, morning: 0, afternoon: 0, evening: 0 };
    var activeHabits = state.habits.filter(function (h) { return h.status !== "archived"; });
    activeHabits.forEach(function (h) {
      var key = h.timeOfDay || "morning";
      if (todCounts[key] == null) todCounts.wholeday += 1;
      else todCounts[key] += 1;
    });
    var todSlices = [
      { label: "Whole Day", value: todCounts.wholeday, color: "#4f46e5" },
      { label: "Morning", value: todCounts.morning, color: "#0ea5e9" },
      { label: "Afternoon", value: todCounts.afternoon, color: "#f59e0b" },
      { label: "Evening", value: todCounts.evening, color: "#8b5cf6" }
    ];

    // Per-Habit 30-Day Consistency Bars
    var habitPerf = activeHabits.map(function (h) {
      return {
        id: h.id,
        name: h.name,
        rate: S.getCompletionRate(h, state.checkIns, S.addDays(today, -29), today, weekStart),
        streak: S.getHabitStreak(h, state.checkIns, today, weekStart).currentStreak
      };
    }).sort(function (a, b) { return b.rate - a.rate; });

    var xpStats = S.computeXPAndBadges(state.habits, state.checkIns);
    var spentXp = state.rewards.filter(function (r) { return Boolean(r.redeemedAt); })
      .reduce(function (sum, r) { return sum + (Number(r.xpCost) || 0); }, 0);
    var availableXp = Math.max(0, xpStats.xp - spentXp);

    var bestStreakOverall = 0;
    activeHabits.forEach(function (h) {
      var bs = S.getHabitStreak(h, state.checkIns, today, weekStart).bestStreak;
      if (bs > bestStreakOverall) bestStreakOverall = bs;
    });

    var html = [];
    html.push(
      '<div class="page-header">' +
        '<div>' +
          '<h1 class="page-title">Progress & Analytics</h1>' +
          '<p class="page-subtitle">Visual insights, distribution charts, and study consistency.</p>' +
        '</div>' +
      '</div>'
    );

    // Top Overview KPI Cards
    html.push(
      '<div class="kpi-grid">' +
        '<div class="card card-compact"><div class="kpi-value">' + weekPct + '%</div><div class="kpi-label">This Week (' + weekDone + '/' + weekDue + ')</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + xpStats.totalCompleted + '</div><div class="kpi-label">Total Check-Ins</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + bestStreakOverall + 'd</div><div class="kpi-label">Best Habit Streak</div></div>' +
        '<div class="card card-compact"><div class="kpi-value">' + xpStats.perfectDays + '</div><div class="kpi-label">Perfect Days</div></div>' +
      '</div>'
    );

    // Section 1: 14-Day Trend Line Chart + Weekday & Monthly Bar Charts
    html.push(
      '<div class="card">' +
        '<h2 class="section-title">1. Consistency Trends & Graphs</h2>' +
        '<div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">' +
          '<strong>14-Day Daily Completion Rate</strong>' +
          '<span class="hint">Hover points for exact date %</span>' +
        '</div>' +
        buildTrendLineSVG(trendPoints) +
        '<div class="analytics-grid" style="margin-top:20px;">' +
          '<div class="chart-subcard">' +
            '<div class="hint" style="margin-bottom:6px;font-weight:600;">Weekday Consistency (Last 4 Weeks)</div>' +
            '<div class="bar-chart">' +
              orderedDays.map(function (dowIdx) {
                var p = weekdayTotals[dowIdx] === 0 ? 0 : Math.round((weekdayDone[dowIdx] / weekdayTotals[dowIdx]) * 100);
                return (
                  '<div class="bar-col">' +
                    '<span class="bar-pct">' + p + '%</span>' +
                    '<div class="bar-track"><div class="bar-fill" style="height:' + p + '%"></div></div>' +
                    '<span class="bar-label">' + dayNames[dowIdx] + '</span>' +
                  '</div>'
                );
              }).join("") +
            '</div>' +
          '</div>' +
          '<div class="chart-subcard">' +
            '<div class="hint" style="margin-bottom:6px;font-weight:600;">Monthly Trend (6 Months)</div>' +
            '<div class="bar-chart" style="grid-template-columns:repeat(6,1fr);">' +
              monthBars.map(function (mb) {
                return (
                  '<div class="bar-col">' +
                    '<span class="bar-pct">' + mb.pct + '%</span>' +
                    '<div class="bar-track"><div class="bar-fill" style="height:' + mb.pct + '%"></div></div>' +
                    '<span class="bar-label">' + mb.label + '</span>' +
                  '</div>'
                );
              }).join("") +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );

    // Section 2: Pie / Donut Charts + Per-Habit Breakdown
    html.push(
      '<div class="card">' +
        '<h2 class="section-title">2. Pie Breakdown & Per-Habit Consistency</h2>' +
        '<div class="analytics-grid">' +
          '<div class="chart-subcard">' +
            '<div class="hint" style="margin-bottom:10px;font-weight:600;">Check-In Status Distribution</div>' +
            buildDonutChartHTML(statusSlices, state.checkIns.length, "Logs", "Log check-ins to see status breakdown.") +
          '</div>' +
          '<div class="chart-subcard">' +
            '<div class="hint" style="margin-bottom:10px;font-weight:600;">Habits by Time of Day</div>' +
            buildDonutChartHTML(todSlices, activeHabits.length, "Habits", "Create habits to see timing distribution.") +
          '</div>' +
        '</div>' +
        (habitPerf.length > 0
          ? '<div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border);">' +
              '<div class="hint" style="margin-bottom:10px;font-weight:600;">30-Day Consistency by Habit</div>' +
              '<div class="habit-bars-list">' +
                habitPerf.map(function (hp) {
                  return (
                    '<div class="habit-bar-row">' +
                      '<div class="habit-bar-head">' +
                        '<span>' + escapeHtml(hp.name) + '</span>' +
                        '<span class="hint">' + hp.rate + '% &bull; ' + hp.streak + 'd streak</span>' +
                      '</div>' +
                      '<div class="progress-bar-track"><div class="progress-bar-fill" style="width:' + hp.rate + '%"></div></div>' +
                    '</div>'
                  );
                }).join("") +
              '</div>' +
            '</div>'
          : '') +
      '</div>'
    );

    // Section 3: 12-Week Heatmap
    html.push(
      '<div class="card">' +
        '<h2 class="section-title">3. 12-Week Activity Heatmap</h2>' +
        '<div class="heatmap-wrap"><div class="heatmap-grid">' + heatCells.join("") + '</div></div>' +
        '<div style="display:flex;align-items:center;gap:6px;margin-top:10px;" class="hint">' +
          '<span>Less</span>' +
          '<span class="heat-cell" data-level="0"></span>' +
          '<span class="heat-cell" data-level="1"></span>' +
          '<span class="heat-cell" data-level="2"></span>' +
          '<span class="heat-cell" data-level="3"></span>' +
          '<span class="heat-cell" data-level="4"></span>' +
          '<span>More</span>' +
        '</div>' +
      '</div>'
    );

    // Section 4: Badges, XP & Optional Custom Rewards
    html.push(
      '<div class="card">' +
        '<h2 class="section-title">4. XP Level, Badges & Rewards</h2>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">' +
          '<div><strong>Level ' + xpStats.level + '</strong> &bull; <span class="muted-text">' + xpStats.xp + ' total XP (' + availableXp + ' XP available for rewards)</span></div>' +
          '<span class="chip chip-shield">Streak Shields: ' + xpStats.availableShields + '</span>' +
        '</div>' +
        '<div class="progress-bar-track" style="margin-bottom:16px;"><div class="progress-bar-fill" style="width:' + xpStats.xpIntoLevel + '%"></div></div>' +
        '<div class="badges-grid" style="margin-bottom:18px;">' +
          xpStats.badges.map(function (b) {
            return (
              '<div class="badge-item ' + (b.unlocked ? "unlocked" : "") + '">' +
                '<strong>' + escapeHtml(b.name) + '</strong>' +
                '<div class="hint">' + escapeHtml(b.desc) + '</div>' +
              '</div>'
            );
          }).join("") +
        '</div>' +
        '<div style="border-top:1px solid var(--border);padding-top:14px;">' +
          '<strong>Custom Rewards</strong>' +
          '<p class="hint" style="margin-bottom:10px;">Define your own study rewards and redeem them using earned XP.</p>' +
          '<form id="reward-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">' +
            '<input type="text" id="reward-name" placeholder="e.g., Watch an episode" maxlength="80" style="flex:2;min-width:180px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface);" required />' +
            '<input type="number" id="reward-cost" placeholder="XP" min="10" max="10000" value="200" style="width:90px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface);" required />' +
            '<button class="btn btn-primary btn-sm" type="submit">Add Reward</button>' +
          '</form>' +
          (state.rewards.length === 0
            ? '<p class="hint">No custom rewards added yet.</p>'
            : state.rewards.map(function (r) {
                var canRedeem = !r.redeemedAt && availableXp >= Number(r.xpCost || 0);
                return (
                  '<div class="reward-row">' +
                    '<div>' +
                      '<strong>' + escapeHtml(r.name) + '</strong> &bull; <span class="hint">' + r.xpCost + ' XP</span>' +
                      (r.redeemedAt ? ' <span class="chip chip-success">Redeemed</span>' : '') +
                    '</div>' +
                    '<div style="display:flex;gap:6px;">' +
                      (!r.redeemedAt
                        ? '<button class="btn btn-secondary btn-sm" data-redeem-reward="' + r.id + '" ' + (canRedeem ? '' : 'disabled') + ' type="button">Redeem</button>'
                        : '') +
                      '<button class="btn btn-secondary btn-sm" data-delete-reward="' + r.id + '" type="button">Remove</button>' +
                    '</div>' +
                  '</div>'
                );
              }).join("")) +
        '</div>' +
      '</div>'
    );

    container.innerHTML = html.join("");

    var rewardForm = container.querySelector("#reward-form");
    if (rewardForm) {
      rewardForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var name = document.getElementById("reward-name").value.trim();
        var cost = Math.max(10, Number(document.getElementById("reward-cost").value) || 100);
        if (!name) return;
        state.rewards.push({ id: uid("rw"), name: name, xpCost: cost, redeemedAt: null });
        persistState();
        render();
        showToast("Reward added.");
      });
    }

    container.querySelectorAll("[data-redeem-reward]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var r = state.rewards.find(function (x) { return x.id === btn.getAttribute("data-redeem-reward"); });
        if (!r || r.redeemedAt) return;
        r.redeemedAt = new Date().toISOString();
        persistState();
        render();
        showToast('Redeemed "' + r.name + '"!');
      });
    });

    container.querySelectorAll("[data-delete-reward]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-delete-reward");
        state.rewards = state.rewards.filter(function (x) { return x.id !== id; });
        persistState();
        render();
      });
    });
  }

  /* ======================== RENDER: SETTINGS VIEW ======================== */

  function renderSettings(container) {
    var settings = (state.profile && state.profile.settings) || {};

    var html = [];
    html.push(
      '<div class="page-header">' +
        '<div>' +
          '<h1 class="page-title">Settings</h1>' +
          '<p class="page-subtitle">Preferences, reminders, and local data backup.</p>' +
        '</div>' +
      '</div>'
    );

    html.push('<div class="card">');
    html.push(
      '<div class="setting-row">' +
        '<div><strong>Theme</strong><div class="hint">Choose light, dark, or match your system.</div></div>' +
        '<select id="setting-theme" style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">' +
          '<option value="light" ' + (settings.theme === "light" ? "selected" : "") + '>Light</option>' +
          '<option value="dark" ' + (settings.theme === "dark" ? "selected" : "") + '>Dark</option>' +
          '<option value="system" ' + (settings.theme === "system" ? "selected" : "") + '>System</option>' +
        '</select>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>Week Starts On</strong><div class="hint">Applies to weekly progress and calendars.</div></div>' +
        '<select id="setting-week-start" style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">' +
          '<option value="1" ' + (settings.weekStartsOn !== 0 ? "selected" : "") + '>Monday</option>' +
          '<option value="0" ' + (settings.weekStartsOn === 0 ? "selected" : "") + '>Sunday</option>' +
        '</select>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>Browser Reminders</strong><div class="hint">Notify when a habit reaches its scheduled reminder time.</div></div>' +
        '<div style="display:flex;align-items:center;gap:10px;">' +
          '<input type="time" id="setting-reminder-time" value="' + escapeHtml(settings.defaultReminderTime || "20:00") + '" style="padding:7px 9px;border:1px solid var(--border);border-radius:10px;background:var(--surface);" />' +
          '<button class="btn ' + (settings.remindersEnabled ? "btn-primary" : "btn-secondary") + ' btn-sm" id="toggle-reminders-btn" type="button">' +
            (settings.remindersEnabled ? "Enabled" : "Enable") +
          '</button>' +
        '</div>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>Export Backup</strong><div class="hint">Download all habits and check-ins as JSON or CSV.</div></div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          '<button class="btn btn-secondary btn-sm" id="export-json-btn" type="button">Export JSON</button>' +
          '<button class="btn btn-secondary btn-sm" id="export-csv-btn" type="button">Export CSV</button>' +
        '</div>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>Import Backup</strong><div class="hint">Restore from a previously exported StudyFlow JSON file.</div></div>' +
        '<div>' +
          '<input type="file" id="import-json-input" accept=".json,application/json" class="hidden" />' +
          '<button class="btn btn-secondary btn-sm" id="import-json-btn" type="button">Import JSON</button>' +
        '</div>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>Reset All Data</strong><div class="hint">Permanently erase all habits, check-ins, and rewards.</div></div>' +
        '<button class="btn btn-danger btn-sm" id="reset-data-btn" type="button">Reset Data</button>' +
      '</div>'
    );

    html.push(
      '<div class="setting-row">' +
        '<div><strong>About StudyFlow</strong><div class="hint">v1.0 &bull; Local-first student habit tracker (Java 17 + Web).</div></div>' +
        '<a class="btn btn-secondary btn-sm" href="/tests.html" target="_blank" rel="noopener">Run Unit Tests</a>' +
      '</div>'
    );

    html.push('</div>');
    container.innerHTML = html.join("");

    container.querySelector("#setting-theme").addEventListener("change", function (e) {
      state.profile.settings.theme = e.target.value;
      applyTheme();
      persistState();
    });

    container.querySelector("#setting-week-start").addEventListener("change", function (e) {
      state.profile.settings.weekStartsOn = Number(e.target.value);
      persistState();
      showToast("Week start updated.");
    });

    container.querySelector("#setting-reminder-time").addEventListener("change", function (e) {
      state.profile.settings.defaultReminderTime = e.target.value;
      persistState();
    });

    container.querySelector("#toggle-reminders-btn").addEventListener("click", async function () {
      if (!state.profile.settings.remindersEnabled) {
        if ("Notification" in window) {
          var perm = await Notification.requestPermission();
          if (perm !== "granted") {
            showToast("Notification permission was denied by browser.");
            return;
          }
        }
        state.profile.settings.remindersEnabled = true;
        showToast("Reminders enabled.");
      } else {
        state.profile.settings.remindersEnabled = false;
        showToast("Reminders disabled.");
      }
      persistState();
      render();
    });

    container.querySelector("#export-json-btn").addEventListener("click", function () {
      Store.exportAsJSON(state);
    });
    container.querySelector("#export-csv-btn").addEventListener("click", function () {
      Store.exportAsCSV(state);
    });

    var fileInput = container.querySelector("#import-json-input");
    container.querySelector("#import-json-btn").addEventListener("click", function () {
      fileInput.click();
    });
    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = JSON.parse(String(reader.result));
          state = Store.normalizeState(parsed);
          persistState();
          applyTheme();
          render();
          showToast("Backup imported successfully.");
        } catch (err) {
          showToast("Invalid JSON backup file.");
        }
      };
      reader.readAsText(file);
    });

    container.querySelector("#reset-data-btn").addEventListener("click", function () {
      openConfirm("Reset All Data", "This will permanently delete all your habits, check-ins, streaks, and rewards.", function () {
        state = Store.defaultState();
        persistState();
        applyTheme();
        render();
        showToast("All data reset.");
      });
    });
  }

  /* ======================== MODALS ======================== */

  function findHabit(id) {
    return state.habits.find(function (h) { return h.id === id; }) || null;
  }

  function updateHabitFormVisibility() {
    var type = document.getElementById("habit-type").value;
    var freq = document.getElementById("habit-frequency").value;
    var dailyMode = document.querySelector('input[name="dailyMode"]:checked').value;

    var tvGroup = document.getElementById("target-value-group");
    var tvLabel = document.getElementById("target-value-label");
    tvGroup.classList.toggle("hidden", type === "boolean");
    tvLabel.textContent = type === "duration" ? "Target Minutes" : "Target Count";

    document.getElementById("daily-pattern-group").classList.toggle("hidden", freq !== "daily");
    document.getElementById("weekday-picker").classList.toggle("hidden", freq !== "daily" || dailyMode !== "weekdays");

    var ptGroup = document.getElementById("period-target-group");
    var ptLabel = document.getElementById("period-target-label");
    ptGroup.classList.toggle("hidden", freq === "daily");
    if (freq === "weekly") ptLabel.textContent = "Completions per week";
    else if (freq === "monthly") ptLabel.textContent = "Completions per month";
    else if (freq === "yearly") ptLabel.textContent = "Completions per year";
  }

  function openHabitModal(habit) {
    document.getElementById("habit-modal-title").textContent = habit ? "Edit Habit" : "New Habit";
    document.getElementById("habit-id").value = habit ? habit.id : "";
    document.getElementById("habit-name").value = habit ? habit.name : "";
    document.getElementById("habit-description").value = habit ? (habit.description || "") : "";
    document.getElementById("habit-type").value = habit ? habit.type : "boolean";
    document.getElementById("habit-target-value").value = habit ? (habit.targetValue || 1) : 1;
    document.getElementById("habit-frequency").value = habit ? habit.frequency : "daily";
    document.getElementById("habit-time-of-day").value = habit ? (habit.timeOfDay || "wholeday") : "wholeday";
    document.getElementById("habit-target-count").value = habit ? (habit.targetCount || 3) : 3;
    document.getElementById("habit-start-date").value = habit && habit.startDate ? habit.startDate : S.getTodayStr();
    document.getElementById("habit-end-date").value = habit && habit.endDate ? habit.endDate : "";
    document.getElementById("habit-reminder").value = habit && habit.reminderTime ? habit.reminderTime : "";
    document.getElementById("habit-avoidance").checked = Boolean(habit && habit.isAvoidance);

    var mode = (habit && habit.dailyMode) || "all";
    document.querySelectorAll('input[name="dailyMode"]').forEach(function (r) {
      r.checked = r.value === mode;
    });

    var weekdays = (habit && Array.isArray(habit.weekdays)) ? habit.weekdays : [1, 2, 3, 4, 5];
    document.querySelectorAll("#weekday-picker input[type='checkbox']").forEach(function (cb) {
      cb.checked = weekdays.indexOf(Number(cb.value)) !== -1;
    });

    updateHabitFormVisibility();
    document.getElementById("habit-modal").classList.remove("hidden");
    document.getElementById("habit-name").focus();
  }

  function closeHabitModal() {
    document.getElementById("habit-modal").classList.add("hidden");
  }

  function openCheckInModal(habitId, dateStr) {
    var habit = findHabit(habitId);
    if (!habit) return;
    var existing = S.findCheckIn(state.checkIns, habitId, dateStr);

    document.getElementById("checkin-modal-title").textContent = habit.name + " (" + dateStr + ")";
    document.getElementById("checkin-habit-id").value = habitId;
    document.getElementById("checkin-date").value = dateStr;
    document.getElementById("checkin-status").value = existing && existing.status !== "partial" ? existing.status : "completed";
    document.getElementById("checkin-note").value = existing ? (existing.note || "") : "";

    var valGroup = document.getElementById("checkin-value-group");
    var valInput = document.getElementById("checkin-value");
    if (habit.type === "boolean") {
      valGroup.classList.add("hidden");
      valInput.value = 1;
    } else {
      valGroup.classList.remove("hidden");
      document.getElementById("checkin-value-label").textContent = habit.type === "duration" ? "Minutes completed" : "Count completed";
      valInput.value = existing ? (existing.value || habit.targetValue || 1) : (habit.targetValue || 1);
    }

    document.getElementById("checkin-modal").classList.remove("hidden");
  }

  function closeCheckInModal() {
    document.getElementById("checkin-modal").classList.add("hidden");
  }

  /* ======================== REMINDERS LOOP ======================== */

  function checkReminders() {
    if (!state.profile || !state.profile.settings || !state.profile.settings.remindersEnabled) return;
    if (!("Notification" in window) || Notification.permission !== "granted") return;

    var now = new Date();
    var hhmm = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    var today = S.getTodayStr();

    state.habits.forEach(function (h) {
      if (!S.isHabitDueOnDate(h, today)) return;
      var targetTime = h.reminderTime || "";
      if (!targetTime || targetTime !== hhmm) return;
      var ci = S.findCheckIn(state.checkIns, h.id, today);
      if (ci && (ci.status === "completed" || ci.status === "skipped")) return;
      var key = h.id + ":" + today;
      if (ui.notifiedToday[key]) return;
      ui.notifiedToday[key] = true;
      new Notification("StudyFlow Reminder", { body: h.name });
    });
  }

  /* ======================== MAIN RENDER & BOOTSTRAP ======================== */

  function render() {
    var container = document.getElementById("app-view");
    if (!container) return;
    if (ui.tab === "today") renderToday(container);
    else if (ui.tab === "habits") renderHabits(container);
    else if (ui.tab === "detail") renderHabitDetail(container);
    else if (ui.tab === "progress") renderProgress(container);
    else if (ui.tab === "settings") renderSettings(container);
  }

  function bindGlobalListeners() {
    document.querySelectorAll("[data-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setTab(btn.getAttribute("data-tab"));
      });
    });

    document.getElementById("close-habit-modal").addEventListener("click", closeHabitModal);
    document.getElementById("cancel-habit-modal").addEventListener("click", closeHabitModal);
    document.getElementById("habit-type").addEventListener("change", updateHabitFormVisibility);
    document.getElementById("habit-frequency").addEventListener("change", updateHabitFormVisibility);
    document.querySelectorAll('input[name="dailyMode"]').forEach(function (r) {
      r.addEventListener("change", updateHabitFormVisibility);
    });

    document.getElementById("habit-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var id = document.getElementById("habit-id").value;
      var name = document.getElementById("habit-name").value.trim();
      if (!name) return;

      var weekdays = [];
      document.querySelectorAll("#weekday-picker input:checked").forEach(function (cb) {
        weekdays.push(Number(cb.value));
      });

      var existing = id ? findHabit(id) : null;
      var payload = {
        id: existing ? existing.id : uid("hb"),
        name: name,
        description: document.getElementById("habit-description").value.trim(),
        type: document.getElementById("habit-type").value,
        targetValue: Math.max(1, Number(document.getElementById("habit-target-value").value) || 1),
        frequency: document.getElementById("habit-frequency").value,
        dailyMode: document.querySelector('input[name="dailyMode"]:checked').value,
        weekdays: weekdays,
        targetCount: Math.max(1, Number(document.getElementById("habit-target-count").value) || 1),
        timeOfDay: document.getElementById("habit-time-of-day").value,
        startDate: document.getElementById("habit-start-date").value || S.getTodayStr(),
        endDate: document.getElementById("habit-end-date").value || "",
        reminderTime: document.getElementById("habit-reminder").value || "",
        isAvoidance: document.getElementById("habit-avoidance").checked,
        status: existing ? existing.status : "active",
        order: existing ? existing.order : state.habits.length,
        createdAt: existing ? existing.createdAt : new Date().toISOString()
      };

      if (existing) {
        var idx = state.habits.findIndex(function (x) { return x.id === existing.id; });
        state.habits[idx] = payload;
        showToast("Habit updated.");
      } else {
        state.habits.push(payload);
        showToast("Habit created.");
      }

      closeHabitModal();
      persistState();
      render();
    });

    document.getElementById("close-checkin-modal").addEventListener("click", closeCheckInModal);
    document.getElementById("cancel-checkin-modal").addEventListener("click", closeCheckInModal);
    document.getElementById("checkin-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var habitId = document.getElementById("checkin-habit-id").value;
      var date = document.getElementById("checkin-date").value;
      var status = document.getElementById("checkin-status").value;
      var value = Number(document.getElementById("checkin-value").value) || 0;
      var note = document.getElementById("checkin-note").value.trim();
      var existing = S.findCheckIn(state.checkIns, habitId, date);
      upsertCheckIn(habitId, date, status, value, note, existing ? existing.shielded : false);
      closeCheckInModal();
      showToast("Check-in saved.");
    });

    document.getElementById("close-confirm-modal").addEventListener("click", closeConfirm);
    document.getElementById("confirm-cancel-btn").addEventListener("click", closeConfirm);
    document.getElementById("confirm-ok-btn").addEventListener("click", function () {
      var cb = confirmCallback;
      closeConfirm();
      if (cb) cb();
    });

    // Keyboard shortcuts (N = New Habit, 1-4 = Switch Tabs, Esc = Close modals)
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        closeHabitModal();
        closeCheckInModal();
        closeConfirm();
        return;
      }
      var tag = document.activeElement && document.activeElement.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        openHabitModal(null);
      } else if (e.key === "1") setTab("today");
      else if (e.key === "2") setTab("habits");
      else if (e.key === "3") setTab("progress");
      else if (e.key === "4") setTab("settings");
    });

    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
    }
  }

  async function init() {
    applyTheme();
    bindGlobalListeners();
    render();

    // Register Service Worker for offline PWA support
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(function () {});
    }

    // Sync with Java 17 backend
    state = await Store.syncFromServer(updateSyncBadge);
    applyTheme();
    render();

    setInterval(checkReminders, 30000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
