/**
 * Deterministic Critical Path Method (CPM) for project task schedules.
 * Durations are working-day units supplied by the user; this module does not
 * infer calendars, holidays, resource constraints or actual site productivity.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function calculateCriticalPath(input) {
  const tasks = Array.isArray(input?.tasks) ? input.tasks : [];
  if (!tasks.length || tasks.length > 200) return { error: "Provide 1–200 project tasks." };
  const byId = new Map();
  for (const task of tasks) {
    const id = typeof task?.id === "string" ? task.id : "";
    const duration = Number(task?.duration_days);
    if (!id || byId.has(id) || !Number.isInteger(duration) || duration < 1 || duration > 3650) {
      return { error: "Each task needs a unique ID and an integer duration from 1 to 3,650 days." };
    }
    const dependencies = Array.isArray(task.dependencies) ? task.dependencies : [];
    if (dependencies.length > 200 || dependencies.some(x => typeof x !== "string") ||
        new Set(dependencies).size !== dependencies.length || dependencies.includes(id)) {
      return { error: "Task dependencies must be unique valid task IDs and cannot include the task itself." };
    }
    byId.set(id, { id, title: String(task.title || id).slice(0, 160), duration, dependencies });
  }
  const successors = new Map([...byId.keys()].map(id => [id, []]));
  const indegree = new Map([...byId.keys()].map(id => [id, 0]));
  for (const task of byId.values()) {
    for (const dep of task.dependencies) {
      if (!byId.has(dep)) return { error: "A dependency references a task outside this project schedule." };
      successors.get(dep).push(task.id);
      indegree.set(task.id, indegree.get(task.id) + 1);
    }
  }
  const queue = [...byId.keys()].filter(id => indegree.get(id) === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of successors.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  if (order.length !== byId.size) return { error: "Task dependencies contain a cycle. Remove the circular dependency before scheduling." };

  const earlyStart = new Map(), earlyFinish = new Map();
  for (const id of order) {
    const task = byId.get(id);
    const start = task.dependencies.reduce((max, dep) => Math.max(max, earlyFinish.get(dep)), 0);
    earlyStart.set(id, start);
    earlyFinish.set(id, start + task.duration);
  }
  const projectDuration = Math.max(...earlyFinish.values());
  const lateStart = new Map(), lateFinish = new Map();
  for (const id of [...order].reverse()) {
    const next = successors.get(id);
    const finish = next.length ? Math.min(...next.map(x => lateStart.get(x))) : projectDuration;
    lateFinish.set(id, finish);
    lateStart.set(id, finish - byId.get(id).duration);
  }
  const scheduled = order.map(id => {
    const task = byId.get(id);
    const slack = lateStart.get(id) - earlyStart.get(id);
    return {
      id, title: task.title, duration_days: task.duration,
      dependencies: task.dependencies,
      early_start_day: earlyStart.get(id), early_finish_day: earlyFinish.get(id),
      late_start_day: lateStart.get(id), late_finish_day: lateFinish.get(id),
      total_float_days: slack, critical: slack === 0
    };
  });
  const startDate = input?.project_start_date;
  if (startDate != null && startDate !== "") {
    const parsedStart = typeof startDate === "string" && DATE_RE.test(startDate)
      ? new Date(startDate + "T00:00:00.000Z") : null;
    if (!parsedStart || Number.isNaN(parsedStart.getTime()) || parsedStart.toISOString().slice(0, 10) !== startDate) {
      return { error: "Project start date must be a valid YYYY-MM-DD date." };
    }
  }
  let projectedFinishDate = null;
  if (startDate) {
    const d = new Date(startDate + "T00:00:00.000Z");
    d.setUTCDate(d.getUTCDate() + projectDuration);
    projectedFinishDate = d.toISOString().slice(0,10);
  }
  return {
    method: "critical_path_method",
    project_duration_days: projectDuration,
    project_start_date: startDate || null,
    projected_finish_date: projectedFinishDate,
    critical_path_task_ids: scheduled.filter(x => x.critical).map(x => x.id),
    tasks: scheduled,
    assumptions: [
      "Durations are user-supplied working-day values; no holiday or non-working-day calendar is applied.",
      "Dependencies are finish-to-start with zero lag.",
      "Resource leveling, weather, procurement constraints and actual progress are not modeled."
    ]
  };
}
