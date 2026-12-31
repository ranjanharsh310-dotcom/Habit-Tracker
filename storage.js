/**
 * StudyFlow Local-First Storage & Java Backend Sync
 * Persists immediately to localStorage and syncs asynchronously with /api/state.
 */
(function (root) {
  "use strict";

  var STORAGE_KEY = "studyflow_state_v1";

  function defaultState() {
    return {
      habits: [],
      checkIns: [],
      rewards: [],
      profile: {
        xp: 0,
        level: 1,
        streakShields: 0,
        badges: [],
        settings: {
          theme: "light", // light | dark | system
          weekStartsOn: 1, // 1 = Monday, 0 = Sunday
          remindersEnabled: false,
          defaultReminderTime: "20:00"
        }
      },
      updatedAt: Date.now()
    };
  }

  function normalizeState(raw) {
    var base = defaultState();
    if (!raw || typeof raw !== "object") return base;
    return {
      habits: Array.isArray(raw.habits) ? raw.habits : [],
      checkIns: Array.isArray(raw.checkIns) ? raw.checkIns : [],
      rewards: Array.isArray(raw.rewards) ? raw.rewards : [],
      profile: {
        xp: raw.profile && typeof raw.profile.xp === "number" ? raw.profile.xp : 0,
        level: raw.profile && typeof raw.profile.level === "number" ? raw.profile.level : 1,
        streakShields: raw.profile && typeof raw.profile.streakShields === "number" ? raw.profile.streakShields : 0,
        badges: raw.profile && Array.isArray(raw.profile.badges) ? raw.profile.badges : [],
        settings: Object.assign({}, base.profile.settings, (raw.profile && raw.profile.settings) || {})
      },
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now()
    };
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      return defaultState();
    }
  }

  function saveLocal(state) {
    state.updatedAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error("Failed to save to localStorage", e);
    }
  }

  async function syncFromServer(onStatus) {
    try {
      var res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error("Server returned " + res.status);
      var remote = normalizeState(await res.json());
      var local = loadLocal();

      // Use whichever snapshot has newer data or non-empty records
      var remoteHasData = remote.habits.length > 0 || remote.checkIns.length > 0 || remote.rewards.length > 0;
      var localHasData = local.habits.length > 0 || local.checkIns.length > 0 || local.rewards.length > 0;

      if (remoteHasData && (!localHasData || remote.updatedAt > local.updatedAt)) {
        saveLocal(remote);
        if (onStatus) onStatus(true, "Synced with Java Server");
        return remote;
      }

      if (localHasData && local.updatedAt >= remote.updatedAt) {
        await pushToServer(local, onStatus);
      } else if (onStatus) {
        onStatus(true, "Synced with Java Server");
      }
      return local;
    } catch (e) {
      if (onStatus) onStatus(false, "Offline (LocalStorage)");
      return loadLocal();
    }
  }

  async function pushToServer(state, onStatus) {
    try {
      var res = await fetch("/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state)
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (onStatus) onStatus(true, "Synced with Java Server");
      return true;
    } catch (e) {
      if (onStatus) onStatus(false, "Offline (LocalStorage)");
      return false;
    }
  }

  function exportAsJSON(state) {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    triggerDownload(blob, "studyflow-backup-" + root.StudySchedule.getTodayStr() + ".json");
  }

  function exportAsCSV(state) {
    var habitNames = {};
    state.habits.forEach(function (h) { habitNames[h.id] = h.name; });
    var lines = ["date,habit,status,value,shielded,note"];
    state.checkIns.forEach(function (ci) {
      var row = [
        ci.date,
        csvCell(habitNames[ci.habitId] || ci.habitId),
        ci.status,
        ci.value == null ? "" : ci.value,
        ci.shielded ? "yes" : "no",
        csvCell(ci.note || "")
      ];
      lines.push(row.join(","));
    });
    var blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    triggerDownload(blob, "studyflow-checkins-" + root.StudySchedule.getTodayStr() + ".csv");
  }

  function csvCell(val) {
    var s = String(val).replace(/"/g, '""');
    return '"' + s + '"';
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  root.StudyStorage = {
    defaultState: defaultState,
    normalizeState: normalizeState,
    loadLocal: loadLocal,
    saveLocal: saveLocal,
    syncFromServer: syncFromServer,
    pushToServer: pushToServer,
    exportAsJSON: exportAsJSON,
    exportAsCSV: exportAsCSV
  };
})(window);
