import test from "node:test";
import assert from "node:assert/strict";
import { calculateCriticalPath } from "../worker/premium-scheduling.js";

test("CPM calculates project duration, floats and critical path", () => {
  const result = calculateCriticalPath({
    project_start_date: "2026-12-07",
    tasks: [
      { id: "A", title: "Excavation", duration_days: 3, dependencies: [] },
      { id: "B", title: "Foundation", duration_days: 4, dependencies: ["A"] },
      { id: "C", title: "Procurement", duration_days: 2, dependencies: [] },
      { id: "D", title: "Structure", duration_days: 5, dependencies: ["B", "C"] }
    ]
  });
  assert.equal(result.project_duration_days, 12);
  assert.equal(result.projected_finish_date, "2026-12-19");
  assert.deepEqual(result.critical_path_task_ids, ["A", "B", "D"]);
  assert.equal(result.tasks.find(x => x.id === "C").total_float_days, 5);
});

test("CPM rejects missing tasks, unknown dependencies and cycles", () => {
  assert.ok(calculateCriticalPath({ tasks: [] }).error);
  assert.match(calculateCriticalPath({ tasks: [{ id: "A", duration_days: 1, dependencies: ["Z"] }] }).error, /outside this project/);
  assert.match(calculateCriticalPath({ tasks: [
    { id: "A", duration_days: 1, dependencies: ["B"] },
    { id: "B", duration_days: 1, dependencies: ["A"] }
  ] }).error, /cycle/);
});

test("CPM rejects invalid durations, duplicate dependencies and invalid dates", () => {
  assert.ok(calculateCriticalPath({ tasks: [{ id: "A", duration_days: 0 }] }).error);
  assert.ok(calculateCriticalPath({ tasks: [
    { id: "A", duration_days: 1 },
    { id: "B", duration_days: 1, dependencies: ["A", "A"] }
  ] }).error);
  assert.ok(calculateCriticalPath({ project_start_date: "2026-02-30", tasks: [{ id: "A", duration_days: 1 }] }).error);
});
