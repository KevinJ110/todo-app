const { ApiError, sendJson, verifyFirebaseUser } = require("./_lib/auth");
const tasks = require("./_lib/task-service");

function requestBody(req) {
  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError("A task operation is required.");
  }
  return body;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }

  try {
    const principal = await verifyFirebaseUser(req);
    const body = requestBody(req);
    let result;

    switch (body.action) {
      case "create":
        result = await tasks.createTask(principal.uid, principal.idToken, body.task, body.requestId);
        break;
      case "update":
        result = { task: await tasks.updateTask(principal.uid, principal.idToken, body.taskId, body.changes) };
        break;
      case "complete":
        result = { task: await tasks.completeTask(principal.uid, principal.idToken, body.taskId, body.completed !== false) };
        break;
      case "delete":
        result = await tasks.deleteTask(principal.uid, principal.idToken, body.taskId);
        break;
      case "clear-completed":
        result = await tasks.clearCompletedTasks(principal.uid, principal.idToken);
        break;
      case "snooze": {
        const minutes = Number(body.minutes);
        if (![5, 10, 15].includes(minutes)) throw new ApiError("Choose a 5, 10, or 15 minute snooze.");
        const task = await tasks.getTaskById(principal.uid, principal.idToken, body.taskId);
        if (!task) throw new ApiError("That task no longer exists.", 404, "TASK_NOT_FOUND");
        result = { task: await tasks.updateTask(principal.uid, principal.idToken, body.taskId, { remSnoozeUntil: new Date(Date.now() + minutes * 60000).toISOString() }) };
        break;
      }
      default:
        throw new ApiError("That task operation is not supported.");
    }

    return sendJson(res, 200, { ok: true, ...result });
  } catch (error) {
    const statusCode = error.statusCode || (error.name === "SyntaxError" ? 400 : 503);
    if (statusCode >= 500) console.error("Task API operation failed:", error.code || "DATABASE_ERROR");
    return sendJson(res, statusCode, { ok: false, error: error.message || "The task operation could not be completed." });
  }
};
