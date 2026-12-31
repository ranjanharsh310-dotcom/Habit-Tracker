/**
 * StudyFlow Pure Scheduling, Streak & Analytics Engine
 * Works identically in browser (window.StudySchedule) and test runners.
 */
(function (root) {
  "use strict";

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function toDateStr(date) {
    return (
      date.getFullYear() +
      "-" +
      pad2(date.getMonth() + 1) +
      "-" +
      pad2(date.getDate())
    );
  }

  function parseDateStr(dateStr) {
    var parts = dateStr.split("-");
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function addDays(dateStr, delta) {
    var d = parseDateStr(dateStr);
    d.setDate(d.getDate() + delta);
    return toDateStr(d);
  }

  function diffDays(startStr, endStr) {
    var a = parseDateStr(startStr);
    var b = parseDateStr(endStr);
    var ms = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
             Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    return Math.round(ms / 86400000);
  }

  function getTodayStr() {
    return toDateStr(new Date());
  }

  function getPeriodBounds(frequency, dateStr, weekStartsOn) {
    var d = parseDateStr(dateStr);
    var startDay = weekStartsOn === 0 ? 0 : 1; // 0=Sunday, 1=Monday
    if (frequency === "weekly") {
      var day = d.getDay();
      var diff = (day - startDay + 7) % 7;
      var s = new Date(d);
      s.setDate(d.getDate() - diff);
      var e = new Date(s);
      e.setDate(s.getDate() + 6);
      return { start: toDateStr(s), end: toDateStr(e) };
    }
    if (frequency === "monthly") {
      var ms = new Date(d.getFullYear(), d.getMonth(), 1);
      var me = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return { start: toDateStr(ms), end: toDateStr(me) };
    }
    if (frequency === "yearly") {
      var ys = new Date(d.getFullYear(), 0, 1);
      var ye = new Date(d.getFullYear(), 11, 31);
      return { start: toDateStr(ys), end: toDateStr(ye) };
    }
    return { start: dateStr, end: dateStr };
  }

  /**
   * Is this habit active and scheduled to appear on dateStr?
   */
  function isHabitDueOnDate(habit, dateStr) {
    if (!habit || habit.status !== "active") return false;
    if (habit.startDate && dateStr < habit.startDate) return false;
    if (habit.endDate && dateStr > habit.endDate) return false;

    if (habit.frequency === "daily") {
      if (habit.dailyMode === "alternate") {
        var anchor = habit.startDate || dateStr;
        var days = diffDays(anchor, dateStr);
        return days >= 0 && days % 2 === 0;
      }
      if (habit.dailyMode === "weekdays" && Array.isArray(habit.weekdays) && habit.weekdays.length > 0) {
        var dow = parseDateStr(dateStr).getDay();
        return habit.weekdays.indexOf(dow) !== -1;
      }
      return true;
    }

    // Weekly, monthly, and yearly habits are actionable on any active day in the period
    return true;
  }

  function getRequiredCompletions(habit) {
    if (!habit) return 1;
    if (habit.frequency === "daily") return 1;
    return Math.max(1, Number(habit.targetCount) || 1);
  }

  function findCheckIn(checkIns, habitId, dateStr) {
    for (var i = 0; i < checkIns.length; i++) {
      if (checkIns[i].habitId === habitId && checkIns[i].date === dateStr) {
        return checkIns[i];
      }
    }
    return null;
  }

  function getPeriodProgress(habit, checkIns, dateStr, weekStartsOn) {
    var bounds = getPeriodBounds(habit.frequency, dateStr, weekStartsOn);
    var completedCount = 0;
    var todayCheckIn = null;

    for (var i = 0; i < checkIns.length; i++) {
      var ci = checkIns[i];
      if (ci.habitId !== habit.id) continue;
      if (ci.date === dateStr) todayCheckIn = ci;
      if (ci.date >= bounds.start && ci.date <= bounds.end && ci.status === "completed") {
        completedCount += 1;
      }
    }

    var required = getRequiredCompletions(habit);
    return {
      start: bounds.start,
      end: bounds.end,
      completedCount: completedCount,
      required: required,
      isPeriodComplete: completedCount >= required,
      todayCheckIn: todayCheckIn
    };
  }

  function evaluateDailyStreaks(habit, checkIns, refDateStr) {
    var start = habit.startDate || refDateStr;
    if (start > refDateStr) {
      return { currentStreak: 0, bestStreak: 0, shieldsEarned: 0, shieldedDates: {} };
    }

    var ciMap = {};
    for (var i = 0; i < checkIns.length; i++) {
      if (checkIns[i].habitId === habit.id) {
        ciMap[checkIns[i].date] = checkIns[i];
      }
    }

    var totalDays = diffDays(start, refDateStr);
    var running = 0;
    var best = 0;
    var consecutiveSinceLastShield = 0;
    var shieldsEarned = 0;
    var shieldedDates = {};

    for (var offset = 0; offset <= totalDays; offset++) {
      var d = addDays(start, offset);
      if (!isHabitDueOnDate(Object.assign({}, habit, { status: "active" }), d)) {
        continue;
      }
      var ci = ciMap[d];
      if (ci && ci.status === "completed") {
        running += 1;
        consecutiveSinceLastShield += 1;
        if (consecutiveSinceLastShield >= 7) {
          shieldsEarned += 1;
          consecutiveSinceLastShield = 0;
        }
        if (running > best) best = running;
      } else if (ci && ci.status === "skipped") {
        // Skipped planned rest day does not punish or break the streak
        continue;
      } else {
        // Missed or unlogged past day (do not penalize today if still in progress)
        if (d === refDateStr && !ci) {
          continue;
        }
        if (ci && ci.shielded) {
          shieldedDates[d] = true;
          continue;
        }
        running = 0;
        consecutiveSinceLastShield = 0;
      }
    }

    return {
      currentStreak: running,
      bestStreak: best,
      shieldsEarned: shieldsEarned,
      shieldedDates: shieldedDates
    };
  }

  function evaluatePeriodStreaks(habit, checkIns, refDateStr, weekStartsOn) {
    var start = habit.startDate || refDateStr;
    if (start > refDateStr) {
      return { currentStreak: 0, bestStreak: 0, shieldsEarned: 0, shieldedDates: {} };
    }

    var required = getRequiredCompletions(habit);
    var cursor = getPeriodBounds(habit.frequency, start, weekStartsOn).start;
    var currentBounds = getPeriodBounds(habit.frequency, refDateStr, weekStartsOn);

    var running = 0;
    var best = 0;
    var guard = 0;

    while (cursor <= currentBounds.start && guard < 400) {
      guard += 1;
      var bounds = getPeriodBounds(habit.frequency, cursor, weekStartsOn);
      var count = 0;
      var skippedCount = 0;
      for (var i = 0; i < checkIns.length; i++) {
        var ci = checkIns[i];
        if (ci.habitId === habit.id && ci.date >= bounds.start && ci.date <= bounds.end) {
          if (ci.status === "completed") count += 1;
          else if (ci.status === "skipped") skippedCount += 1;
        }
      }

      var isCurrentPeriod = bounds.start === currentBounds.start;
      if (count >= required) {
        running += 1;
        if (running > best) best = running;
      } else if (!isCurrentPeriod) {
        if (skippedCount > 0 && count === 0) {
          // Rest period skipped
        } else {
          running = 0;
        }
      }

      cursor = addDays(bounds.end, 1);
    }

    return {
      currentStreak: running,
      bestStreak: best,
      shieldsEarned: Math.floor(best / 7),
      shieldedDates: {}
    };
  }

  function getHabitStreak(habit, checkIns, refDateStr, weekStartsOn) {
    if (!habit) return { currentStreak: 0, bestStreak: 0, shieldsEarned: 0, shieldedDates: {} };
    if (habit.frequency === "daily") {
      return evaluateDailyStreaks(habit, checkIns, refDateStr);
    }
    return evaluatePeriodStreaks(habit, checkIns, refDateStr, weekStartsOn);
  }

  function getCompletionRate(habit, checkIns, startDateStr, endDateStr, weekStartsOn) {
    if (!habit) return 0;
    var effectiveStart = habit.startDate && habit.startDate > startDateStr ? habit.startDate : startDateStr;
    if (effectiveStart > endDateStr) return 0;

    if (habit.frequency === "daily") {
      var totalDue = 0;
      var completed = 0;
      var totalDays = diffDays(effectiveStart, endDateStr);
      var ciMap = {};
      for (var i = 0; i < checkIns.length; i++) {
        if (checkIns[i].habitId === habit.id) ciMap[checkIns[i].date] = checkIns[i];
      }
      for (var offset = 0; offset <= totalDays; offset++) {
        var d = addDays(effectiveStart, offset);
        if (!isHabitDueOnDate(Object.assign({}, habit, { status: "active" }), d)) continue;
        var ci = ciMap[d];
        if (ci && ci.status === "skipped") continue;
        totalDue += 1;
        if (ci && ci.status === "completed") completed += 1;
      }
      return totalDue === 0 ? 0 : Math.round((completed / totalDue) * 100);
    }

    // Period-based completion rate
    var progress = getPeriodProgress(habit, checkIns, endDateStr, weekStartsOn);
    return Math.min(100, Math.round((progress.completedCount / progress.required) * 100));
  }

  function isPerfectDay(habits, checkIns, dateStr) {
    var dueDaily = habits.filter(function (h) {
      return h.frequency === "daily" && isHabitDueOnDate(h, dateStr);
    });
    if (dueDaily.length === 0) return false;
    return dueDaily.every(function (h) {
      var ci = findCheckIn(checkIns, h.id, dateStr);
      return ci && (ci.status === "completed" || ci.status === "skipped");
    }) && dueDaily.some(function (h) {
      var ci = findCheckIn(checkIns, h.id, dateStr);
      return ci && ci.status === "completed";
    });
  }

  function getOverallStreak(habits, checkIns, refDateStr) {
    var streak = 0;
    for (var offset = 0; offset < 365; offset++) {
      var d = addDays(refDateStr, -offset);
      var dueDaily = habits.filter(function (h) {
        return h.frequency === "daily" && isHabitDueOnDate(h, d);
      });
      if (dueDaily.length === 0) continue;

      var allDone = dueDaily.every(function (h) {
        var ci = findCheckIn(checkIns, h.id, d);
        return ci && (ci.status === "completed" || ci.status === "skipped");
      });
      var anyCompleted = dueDaily.some(function (h) {
        var ci = findCheckIn(checkIns, h.id, d);
        return ci && ci.status === "completed";
      });

      if (allDone && anyCompleted) {
        streak += 1;
      } else if (offset === 0) {
        // Today still in progress
        continue;
      } else {
        break;
      }
    }
    return streak;
  }

  function computeXPAndBadges(habits, checkIns) {
    var completedCheckIns = checkIns.filter(function (ci) {
      return ci.status === "completed";
    });

    // 10 XP per completed habit
    var xp = completedCheckIns.length * 10;

    // Group checkIns by date to award +25 XP for each Perfect Day
    var uniqueDates = {};
    for (var i = 0; i < completedCheckIns.length; i++) {
      uniqueDates[completedCheckIns[i].date] = true;
    }

    var perfectDays = 0;
    Object.keys(uniqueDates).forEach(function (d) {
      if (isPerfectDay(habits, checkIns, d)) {
        perfectDays += 1;
        xp += 25;
      }
    });

    var level = Math.floor(xp / 100) + 1;
    var xpIntoLevel = xp % 100;
    var xpForNext = 100;

    var today = getTodayStr();
    var maxBestStreak = 0;
    var totalShieldsEarned = 0;
    habits.forEach(function (h) {
      var st = getHabitStreak(h, checkIns, today, 1);
      if (st.bestStreak > maxBestStreak) maxBestStreak = st.bestStreak;
      totalShieldsEarned += st.shieldsEarned;
    });

    // Check if user achieved at least one perfect 7-day week
    var hasPerfectWeek = false;
    var dateList = Object.keys(uniqueDates).sort();
    if (dateList.length >= 7) {
      for (var j = 0; j < dateList.length; j++) {
        var weekOk = true;
        for (var k = 0; k < 7; k++) {
          if (!isPerfectDay(habits, checkIns, addDays(dateList[j], k))) {
            weekOk = false;
            break;
          }
        }
        if (weekOk) {
          hasPerfectWeek = true;
          break;
        }
      }
    }

    var badges = [
      { id: "streak-7", name: "7-Day Streak", desc: "Maintain a 7-day streak on any habit", unlocked: maxBestStreak >= 7 },
      { id: "checkins-30", name: "30 Check-Ins", desc: "Log 30 completed study check-ins", unlocked: completedCheckIns.length >= 30 },
      { id: "perfect-week", name: "Perfect Week", desc: "Complete all daily habits for 7 straight days", unlocked: hasPerfectWeek },
      { id: "checkins-100", name: "100 Check-Ins", desc: "Log 100 completed study check-ins", unlocked: completedCheckIns.length >= 100 }
    ];

    var shieldsUsed = checkIns.filter(function (ci) { return ci.shielded; }).length;
    var availableShields = Math.max(0, totalShieldsEarned - shieldsUsed);

    return {
      xp: xp,
      level: level,
      xpIntoLevel: xpIntoLevel,
      xpForNext: xpForNext,
      perfectDays: perfectDays,
      totalCompleted: completedCheckIns.length,
      availableShields: availableShields,
      badges: badges
    };
  }

  var api = {
    toDateStr: toDateStr,
    parseDateStr: parseDateStr,
    addDays: addDays,
    diffDays: diffDays,
    getTodayStr: getTodayStr,
    getPeriodBounds: getPeriodBounds,
    isHabitDueOnDate: isHabitDueOnDate,
    getRequiredCompletions: getRequiredCompletions,
    findCheckIn: findCheckIn,
    getPeriodProgress: getPeriodProgress,
    getHabitStreak: getHabitStreak,
    getCompletionRate: getCompletionRate,
    isPerfectDay: isPerfectDay,
    getOverallStreak: getOverallStreak,
    computeXPAndBadges: computeXPAndBadges
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.StudySchedule = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
