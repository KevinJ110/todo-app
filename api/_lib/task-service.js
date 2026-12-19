const { createHash } = require("node:crypto");
const { ApiError } = require("./auth");
const { decodeDocument, encodeFields, firestoreRequest } = require("./firebase-rest");

const WORKSPACES = new Set(["work", "personal", "school", "other"]);
const PRIORITIES = new Set(["Critical", "High", "Medium", "Low"]);
const STATUSES = new Set(["To Do", "In Progress", "Done"]);
const REMINDER_FREQUENCIES = new Set(["none", "daily", "3x", "4x"]);
const REMINDER_LEADS = new Set(["0", "5", "10", "15", "30"]);
const TASK_FIELDS = new Set([
  "title", "ws", "cat", "priority", "status", "due", "dueTime", "notes",
  "escalated", "remEnabled", "remLead", "remManual",
  "remFrequency", "timeZone", "remSnoozeUntil",
]);

function validDate(value) {
  if (value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validLocalDateTime(value) {
  if (value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const [date, time] = value.split("T");
  return validDate(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

function validTimeZone(value) {
  if (typeof value !== "string" || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function sanitizeTask(input, { partial = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError("Task details are required.");
  }
  const unknown = Object.keys(input).filter((key) => !TASK_FIELDS.has(key));
  if (unknown.length) throw new ApiError("One or more task fields are not editable.");

  const output = {};
  if (!partial || Object.hasOwn(input, "title")) {
    const title = typeof input.title === "string" ? input.title.trim().slice(0, 160) : "";
    if (!title) throw new ApiError("Enter a task title.");
    output.title = title;
  }
  if (!partial || Object.hasOwn(input, "ws")) output.ws = WORKSPACES.has(input.ws) ? input.ws : "personal";
  if (!partial || Object.hasOwn(input, "cat")) output.cat = typeof input.cat === "string" ? input.cat.trim().slice(0, 40) || "General" : "General";
  if (!partial || Object.hasOwn(input, "priority")) output.priority = PRIORITIES.has(input.priority) ? input.priority : "Medium";
  if (!partial || Object.hasOwn(input, "status")) output.status = STATUSES.has(input.status) ? input.status : "To Do";
  if (!partial || Object.hasOwn(input, "due")) {
    if (typeof input.due !== "string" || !validDate(input.due)) throw new ApiError("The due date is invalid.");
    output.due = input.due;
  }
  if (!partial || Object.hasOwn(input, "dueTime")) {
    if (typeof input.dueTime !== "string" || (input.dueTime !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.dueTime))) throw new ApiError("The due time is invalid.");
    output.dueTime = input.dueTime;
  }
  if (!partial || Object.hasOwn(input, "notes")) output.notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 500) : "";
  if (!partial || Object.hasOwn(input, "escalated")) output.escalated = input.escalated === true;
  if (!partial || Object.hasOwn(input, "remEnabled")) output.remEnabled = input.remEnabled === true;
  if (!partial || Object.hasOwn(input, "remLead")) {
    const lead = String(input.remLead ?? "10");
    if (!REMINDER_LEADS.has(lead)) throw new ApiError("Choose a supported reminder lead time.");
    output.remLead = lead;
  }
  if (!partial || Object.hasOwn(input, "remManual")) {
    const manual = input.remManual ?? "";
    if (typeof manual !== "string" || !validLocalDateTime(manual)) throw new ApiError("The custom reminder time is invalid.");
    output.remManual = manual;
  }
  if (!partial || Object.hasOwn(input, "remFrequency")) {
    const frequency = input.remFrequency ?? "none";
    if (!REMINDER_FREQUENCIES.has(frequency)) throw new ApiError("Choose a supported repeat cadence.");
    output.remFrequency = frequency;
  }
  if (Object.hasOwn(input, "timeZone")) {
    if (!validTimeZone(input.timeZone)) throw new ApiError("The time zone is invalid.");
    output.timeZone = input.timeZone;
  }
  if (Object.hasOwn(input, "remSnoozeUntil")) {
    const date = input.remSnoozeUntil === "" ? null : new Date(input.remSnoozeUntil);
    if (date && Number.isNaN(date.getTime())) throw new ApiError("The snooze time is invalid.");
    output.remSnoozeUntil = date ? date.toISOString() : "";
  }

  return output;
}

function taskCollectionPath(uid) {
  return `/users/${encodeURIComponent(uid)}/tasks`;
}

function taskDocumentPath(uid, taskId) {
  if (typeof taskId !== "string" || !/^[A-Za-z0-9_-]{1,150}$/.test(taskId)) {
    throw new ApiError("The task identifier is invalid.");
  }
  return `${taskCollectionPath(uid)}/${encodeURIComponent(taskId)}`;
}

async function getTaskResource(uid, idToken, taskId) {
  return firestoreRequest(taskDocumentPath(uid, taskId), idToken, { allowNotFound: true });
}

async function getTaskById(uid, idToken, taskId) {
  return decodeDocument(await getTaskResource(uid, idToken, taskId));
}

async function listTaskResources(uid, idToken) {
  const resources = [];
  let pageToken;
  do {
    const page = await firestoreRequest(taskCollectionPath(uid), idToken, {
      params: { pageSize: 1000, pageToken },
    });
    resources.push(...(page.documents || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return resources;
}

async function getTasks(uid, idToken) {
  const resources = await listTaskResources(uid, idToken);
  return resources.map(decodeDocument).sort((a, b) => Number(b.created || 0) - Number(a.created || 0));
}

function stableTaskId(uid, requestId, title) {
  const normalizedTitle = title.trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
  return createHash("sha256").update(`${uid}:${requestId}:${normalizedTitle}`).digest("hex").slice(0, 32);
}

async function createTask(uid, idToken, input, requestId) {
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{12,100}$/.test(requestId)) {
    throw new ApiError("A valid request identifier is required.");
  }
  const task = sanitizeTask(input);
  const id = stableTaskId(uid, requestId, task.title);
  const existing = await getTaskById(uid, idToken, id);
  if (existing) return { task: existing, created: false };

  const now = Date.now();
  const record = {
    ...task,
    created: now,
    updated: now,
    remEnabled: task.remEnabled === true,
    timeZone: task.timeZone || "Africa/Johannesburg",
    remSnoozeUntil: "",
  };
  try {
    await firestoreRequest(taskDocumentPath(uid, id), idToken, {
      method: "PATCH",
      params: { "currentDocument.exists": false },
      body: { fields: encodeFields(record) },
    });
  } catch (error) {
    if (error.statusCode !== 400 && error.statusCode !== 409) throw error;
    const alreadyCreated = await getTaskById(uid, idToken, id);
    if (!alreadyCreated) throw error;
    return { task: alreadyCreated, created: false };
  }

  const confirmed = await getTaskById(uid, idToken, id);
  if (!confirmed) throw new ApiError("Task creation was not confirmed by Firestore.", 503, "TASK_NOT_CONFIRMED");
  return { task: confirmed, created: true };
}

async function updateTask(uid, idToken, taskId, changes) {
  const safeChanges = sanitizeTask(changes, { partial: true });
  if (!Object.keys(safeChanges).length) throw new ApiError("No valid task changes were provided.");
  const current = await getTaskResource(uid, idToken, taskId);
  if (!current) throw new ApiError("That task no longer exists.", 404, "TASK_NOT_FOUND");
  safeChanges.updated = Date.now();
  try {
    await firestoreRequest(taskDocumentPath(uid, taskId), idToken, {
      method: "PATCH",
      params: {
        "updateMask.fieldPaths": Object.keys(safeChanges),
        "currentDocument.updateTime": current.updateTime,
      },
      body: { fields: encodeFields(safeChanges) },
    });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 409) {
      throw new ApiError("This task changed elsewhere. Refresh and try again.", 409, "TASK_CONFLICT");
    }
    throw error;
  }
  const confirmed = await getTaskById(uid, idToken, taskId);
  if (!confirmed) throw new ApiError("Task update could not be confirmed.", 503, "TASK_NOT_CONFIRMED");
  return confirmed;
}

async function completeTask(uid, idToken, taskId, completed = true) {
  return updateTask(uid, idToken, taskId, { status: completed ? "Done" : "To Do" });
}

async function deleteTask(uid, idToken, taskId) {
  const current = await getTaskResource(uid, idToken, taskId);
  if (!current) throw new ApiError("That task no longer exists.", 404, "TASK_NOT_FOUND");
  await firestoreRequest(taskDocumentPath(uid, taskId), idToken, {
    method: "DELETE",
    params: { "currentDocument.updateTime": current.updateTime },
  });
  if (await getTaskById(uid, idToken, taskId)) {
    throw new ApiError("Task deletion was not confirmed by Firestore.", 503, "TASK_NOT_CONFIRMED");
  }
  return { deleted: true, taskId };
}

async function clearCompletedTasks(uid, idToken, expectedTaskIds) {
  const resources = await listTaskResources(uid, idToken);
  const allowedIds = Array.isArray(expectedTaskIds) ? new Set(expectedTaskIds) : null;
  const completed = resources.filter((resource) => resource.fields?.status?.stringValue === "Done" && (!allowedIds || allowedIds.has(resource.name.split("/").pop())));
  let deletedCount = 0;
  for (let offset = 0; offset < completed.length; offset += 450) {
    const writes = completed.slice(offset, offset + 450).map((resource) => ({
      delete: resource.name,
      currentDocument: { updateTime: resource.updateTime },
    }));
    await firestoreRequest(":commit", idToken, {
      method: "POST",
      body: { writes },
      timeoutMs: 15000,
    });
    deletedCount += writes.length;
  }
  return { deletedCount };
}

function resolveTaskByTitle(tasks, query) {
  const normalizedQuery = String(query || "").trim().toLocaleLowerCase("en").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ");
  if (!normalizedQuery) return { task: null, matches: [], reason: "Tell me which task you mean." };
  const queryWords = normalizedQuery.split(" ").filter((word) => word.length > 1);
  const scored = tasks.map((task) => {
    const title = String(task.title || "").toLocaleLowerCase("en").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
    const titleWords = new Set(title.split(" ").filter(Boolean));
    let score = 0;
    if (title === normalizedQuery) score = 1;
    else if (title.includes(normalizedQuery) || normalizedQuery.includes(title)) score = 0.9;
    else if (queryWords.length) score = queryWords.filter((word) => titleWords.has(word)).length / queryWords.length;
    return { task, score };
  }).filter((item) => item.score >= 0.6).sort((a, b) => b.score - a.score);
  if (!scored.length) return { task: null, matches: [], reason: "I couldn't find a matching task. Nothing was changed." };
  const topScore = scored[0].score;
  const matches = scored.filter((item) => item.score === topScore).map((item) => item.task);
  if (matches.length !== 1) return { task: null, matches, reason: "More than one task matches. Ask which one they mean before changing anything." };
  return { task: matches[0], matches: [matches[0]], reason: "" };
}

async function mutateTaskByTitle(uid, idToken, titleQuery, operation) {
  const tasks = await getTasks(uid, idToken);
  const resolved = resolveTaskByTitle(tasks, titleQuery);
  if (!resolved.task) return { ok: false, error: resolved.reason, matches: resolved.matches.map(({ id, title, due, status }) => ({ id, title, due, status })) };
  return operation(resolved.task);
}

module.exports = {
  clearCompletedTasks,
  completeTask,
  createTask,
  deleteTask,
  getTaskById,
  getTasks,
  mutateTaskByTitle,
  resolveTaskByTitle,
  sanitizeTask,
  updateTask,
  validDate,
  validLocalDateTime,
  validTimeZone,
};
