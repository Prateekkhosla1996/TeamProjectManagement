import type { UsageData, OtpChallenge, InviteInfo, ImportResult, ImportRow, ArchivedData, PurgeResult, Attachment, EmailMode, MeResponse, MyTasksResponse, OnboardingProgress, OnboardingState, ActivityItem, BriefState, Department, PeriodSummary, DashboardData, DocFull, DocSummary, TemplateInfo, TimeEntry, ViewConfig, Comment, ListDetail, Member, NotificationItem, SearchResult, SpaceNode, Tag, Task, TaskDetail, User, Workspace, AddMemberResult, InvitePreview } from "@team-pm/shared";

const TOKEN_KEY = "teampm.token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Status 0 means no complete answer arrived: the device is offline, or the connection dropped partway. */
export const isConnectionError = (e: unknown) => e instanceof ApiError && e.status === 0;
const dropped = (method: string) => new ApiError(0, method === "GET"
  ? "The connection dropped while loading. Check your internet and try again."
  : "The connection dropped before the answer came back, so this may or may not have been saved. Refresh the page to check.");

/** Sends a request and reads its JSON. A successful answer that is cut off is an error, never an empty result. */
async function send(path: string, init: RequestInit & { method: string }): Promise<{ res: Response; data: any }> {
  let res: Response;
  try { res = await fetch(path, init); } catch { throw dropped(init.method); }
  try { return { res, data: await res.json() }; } catch {
    if (res.ok) throw dropped(init.method);
    return { res, data: {} };
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const { res, data } = await send(`/api${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event("teampm:signout")); }
    throw new ApiError(res.status, data?.error?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

type AuthResult = { token: string; user: User };
/** Sign-in and sign-up answer with either a finished sign-in or a request for the emailed code. */
export type AuthStep = AuthResult | OtpChallenge;
export const needsCode = (r: AuthStep): r is OtpChallenge => (r as OtpChallenge).otpRequired === true;

/** Downloads the whole workspace as CSV (admins only). Returns the file and the name the server suggested. */
async function exportWorkspace(wid: string, kind: "csv" | "backup" = "csv"): Promise<{ blob: Blob; filename: string }> {
  const token = getToken();
  const res = await fetch(`/api/workspaces/${wid}/${kind === "csv" ? "export.csv" : "backup.json"}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event("teampm:signout")); }
    throw new ApiError(res.status, (await res.json().catch(() => ({})))?.error?.message ?? `Export failed (${res.status})`);
  }
  const m = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "");
  return { blob: await res.blob(), filename: m?.[1] ?? "team-pm-export.csv" };
}

/** Raw-body upload (not JSON). The browser sets Content-Length from the File, which the server requires. */
async function uploadFile(taskId: string, file: File): Promise<Attachment> {
  const token = getToken();
  const { res, data } = await send(`/api/tasks/${taskId}/attachments`, {
    method: "POST",
    body: file,
    headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name || "file"), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event("teampm:signout")); }
    throw new ApiError(res.status, data?.error?.message ?? `Upload failed (${res.status})`);
  }
  return data.attachment as Attachment;
}

/** Files need the sign-in header, so they are fetched as blobs rather than linked directly. */
async function fileBlob(id: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(`/api/attachments/${id}/content`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({})))?.error?.message ?? `Could not load the file (${res.status})`);
  return res.blob();
}

export const api = {
  uploadFile,
  fileBlob,
  deleteAttachment: (id: string) => req("DELETE", `/attachments/${id}`),
  authConfig: () => req<{ allowedDomains: string[]; signup: "open" | "invite-only"; passwordResetByEmail: boolean; otp: boolean }>("GET", "/auth/config"),
  forgot: (email: string) => req<{ ok: boolean; message: string }>("POST", "/auth/forgot", { email }),
  reset: (token: string, password: string) => req<AuthResult>("POST", "/auth/reset", { token, password }),
  createResetLink: (wid: string, userId: string) => req<{ sentTo: string | null; url: string | null; expiresInMinutes: number }>("POST", `/workspaces/${wid}/members/${userId}/reset-link`, {}),
  signOutEverywhere: () => req("POST", "/me/sign-out-everywhere", {}),
  exportWorkspace,
  register: (b: { email: string; name: string; password: string; inviteToken?: string }) => req<AuthStep>("POST", "/auth/register", b),
  login: (b: { email: string; password: string }) => req<AuthStep>("POST", "/auth/login", b),
  verifyCode: (challenge: string, code: string) => req<AuthResult>("POST", "/auth/verify", { challenge, code }),
  resendCode: (challenge: string) => req<{ ok: boolean; expiresInMinutes: number }>("POST", "/auth/resend", { challenge }),
  changePassword: (b: { currentPassword: string; newPassword: string }) => req<{ ok: boolean; token: string }>("POST", "/me/password", b),
  me: () => req<MeResponse>("GET", "/me"),
  setOnboarding: (b: { tourSeen?: boolean; checklistHidden?: boolean }) => req<OnboardingState>("PUT", "/me/onboarding", b),
  onboardingProgress: (wid: string) => req<OnboardingProgress>("GET", `/workspaces/${wid}/onboarding`),
  setEmailMode: (mode: EmailMode) => req<{ mode: EmailMode; available: boolean }>("PUT", "/me/email", { mode }),
  tree: (wid: string) => req<{ spaces: SpaceNode[] }>("GET", `/workspaces/${wid}/tree`),
  archived: (wid: string) => req<ArchivedData>("GET", `/workspaces/${wid}/archived`),
  listSubtasks: (listId: string) => req<{ tasks: Task[]; values: Record<string, Record<string, string>> }>("GET", `/lists/${listId}/subtasks`),
  deleteArchived: (wid: string) => req<PurgeResult>("DELETE", `/workspaces/${wid}/archived`),
  deleteSpace: (id: string) => req<PurgeResult>("DELETE", `/spaces/${id}`),
  deleteList: (id: string) => req<PurgeResult>("DELETE", `/lists/${id}`),
  members: (wid: string) => req<{ members: Member[]; departments: Department[] }>("GET", `/workspaces/${wid}/members`),
  createDepartment: (wid: string, name: string) => req<Department>("POST", `/workspaces/${wid}/departments`, { name }),
  patchDepartment: (wid: string, id: string, b: { name?: string; color?: string }) => req<Department>("PATCH", `/workspaces/${wid}/departments/${id}`, b),
  deleteDepartment: (wid: string, id: string) => req("DELETE", `/workspaces/${wid}/departments/${id}`),
  moveToDepartment: (wid: string, departmentId: string | null, userIds: string[]) => req("POST", `/workspaces/${wid}/departments/move`, { departmentId, userIds }),
  setMemberRole: (wid: string, uid: string, role: string) => req("PATCH", `/workspaces/${wid}/members/${uid}`, { role }),
  removeMember: (wid: string, uid: string) => req("DELETE", `/workspaces/${wid}/members/${uid}`),
  connectDetails: (handle: string) => req<{ clientName: string; clientDomain: string | null; redirectHost: string; loopback: boolean; scope: string[] }>("GET", `/oauth/consent/${encodeURIComponent(handle)}`),
  connectDecide: (b: { handle: string; allow: boolean; write: boolean }) => req<{ redirectTo: string }>("POST", "/oauth/consent", b),
  pushConfig: () => req<{ publicKey: string | null }>("GET", "/push/config"),
  pushDevices: () => req<{ devices: { id: string; device: string; createdAt: string; lastSentAt: string | null }[] }>("GET", "/push/subscriptions"),
  pushSubscribe: (b: { endpoint: string; keys: { p256dh: string; auth: string }; device?: string }) => req("POST", "/push/subscriptions", b),
  pushUnsubscribe: (b: { endpoint?: string; id?: string }) => req("POST", "/push/subscriptions/remove", b),
  pushTest: () => req<{ sent: number; failed: number }>("POST", "/push/test"),
  connections: () => req<{ connections: { id: string; name: string; canChange: boolean; connectedAt: string; expiresAt: string | null }[] }>("GET", "/me/connections"),
  disconnect: (id: string) => req("DELETE", `/me/connections/${encodeURIComponent(id)}`),
  addPerson:(wid: string, name: string) => req<Member>("POST", `/workspaces/${wid}/people`, { name }),
  renamePerson: (wid: string, uid: string, name: string) => req("PATCH", `/workspaces/${wid}/people/${uid}`, { name }),
  mergePerson: (wid: string, uid: string, intoUserId: string) => req("POST", `/workspaces/${wid}/people/${uid}/merge`, { intoUserId }),
  updateWorkspace: (wid: string, body: { name?: string; timezone?: string }) => req<{ id: string; name: string; timezone: string }>("PATCH", `/workspaces/${wid}`, body),
  addMember: (wid: string, body: { email: string; name?: string; role: string }) => req<AddMemberResult>("POST", `/workspaces/${wid}/members/add`, body),
  invitePreview: (token: string) => req<InvitePreview>("GET", `/auth/invite/${encodeURIComponent(token)}`),
  createInvite: (wid: string, role: string, singleUse = false) => req<{ token: string }>("POST", `/workspaces/${wid}/invites`, { role, singleUse }),
  invites: (wid: string) => req<{ invites: InviteInfo[] }>("GET", `/workspaces/${wid}/invites`),
  revokeInvite: (wid: string, id: number) => req("DELETE", `/workspaces/${wid}/invites/${id}`),
  acceptInvite: (token: string) => req<{ workspaceId: string }>("POST", `/invites/${token}/accept`),
  createSpace: (wid: string, name: string) => req<{ id: string }>("POST", `/workspaces/${wid}/spaces`, { name }),
  patchSpace: (id: string, b: object) => req("PATCH", `/spaces/${id}`, b),
  createList: (spaceId: string, name: string) => req<{ id: string }>("POST", `/spaces/${spaceId}/lists`, { name }),
  patchList: (id: string, b: object) => req("PATCH", `/lists/${id}`, b),
  list: (id: string) => req<ListDetail>("GET", `/lists/${id}`),
  createStatus: (listId: string, b: object) => req("POST", `/lists/${listId}/statuses`, b),
  patchStatus: (id: string, b: object) => req("PATCH", `/statuses/${id}`, b),
  deleteStatus: (id: string, moveTo?: string) => req("DELETE", `/statuses/${id}${moveTo ? `?moveTo=${moveTo}` : ""}`),
  createTask: (listId: string, b: object) => req<{ task: Task }>("POST", `/lists/${listId}/tasks`, b),
  task: (id: string) => req<TaskDetail>("GET", `/tasks/${id}`),
  patchTask: (id: string, b: object) => req<{ task: Task }>("PATCH", `/tasks/${id}`, b),
  deleteTask: (id: string) => req("DELETE", `/tasks/${id}`),
  myTasks: (wid: string, who?: string) => req<MyTasksResponse>("GET", `/workspaces/${wid}/my-tasks${who ? `?who=${encodeURIComponent(who)}` : ""}`),
  comments: (taskId: string) => req<{ comments: Comment[] }>("GET", `/tasks/${taskId}/comments`),
  addComment: (taskId: string, b: { body: string; mentionIds: string[] }) => req<{ comment: Comment }>("POST", `/tasks/${taskId}/comments`, b),
  patchComment: (id: string, body: string) => req("PATCH", `/comments/${id}`, { body }),
  deleteComment: (id: string) => req("DELETE", `/comments/${id}`),
  notifications: (wid: string) => req<{ unread: number; notifications: NotificationItem[] }>("GET", `/workspaces/${wid}/notifications`),
  markRead: (wid: string, ids?: string[]) => req("POST", `/workspaces/${wid}/notifications/read`, ids ? { ids } : {}),
  search: (wid: string, q: string) => req<{ results: SearchResult[] }>("GET", `/workspaces/${wid}/search?q=${encodeURIComponent(q)}`),
  createField: (listId: string, b: object) => req<{ id: string }>("POST", `/lists/${listId}/fields`, b),
  patchField: (id: string, b: object) => req("PATCH", `/fields/${id}`, b),
  deleteField: (id: string) => req("DELETE", `/fields/${id}`),
  setFieldValue: (taskId: string, fieldId: string, value: string | null) => req("PUT", `/tasks/${taskId}/fields/${fieldId}`, { value }),
  addDependency: (taskId: string, blockedById: string) => req("POST", `/tasks/${taskId}/dependencies`, { blockedById }),
  removeDependency: (taskId: string, blockedById: string) => req("DELETE", `/tasks/${taskId}/dependencies/${blockedById}`),
  timeEntries: (taskId: string) => req<{ entries: TimeEntry[] }>("GET", `/tasks/${taskId}/time`),
  addTime: (taskId: string, b: { durationSec: number; note?: string }) => req("POST", `/tasks/${taskId}/time`, b),
  startTimer: (taskId: string) => req("POST", `/tasks/${taskId}/time/start`, {}),
  stopTimer: (id: string) => req("POST", `/time/${id}/stop`, {}),
  deleteTime: (id: string) => req("DELETE", `/time/${id}`),
  runningTimer: (wid: string) => req<{ running: { id: string; taskId: string; taskTitle: string; listId: string; startedAt: string } | null }>("GET", `/workspaces/${wid}/timer`),
  createView: (listId: string, b: { name: string; config: ViewConfig; shared: boolean }) => req<{ id: string }>("POST", `/lists/${listId}/views`, b),
  deleteView: (id: string) => req("DELETE", `/views/${id}`),
  importTasks: (listId: string, rows: ImportRow[]) => req<ImportResult>("POST", `/lists/${listId}/import`, { rows }),
  tags: (wid: string, withCounts = false) => req<{ tags: Tag[] }>("GET", `/workspaces/${wid}/tags${withCounts ? "" : "?counts=0"}`),
  createTag: (wid: string, b: { name: string; color?: string }) => req<{ tag: Tag }>("POST", `/workspaces/${wid}/tags`, b),
  patchTag: (id: string, b: { name?: string; color?: string }) => req("PATCH", `/tags/${id}`, b),
  deleteTag: (id: string) => req("DELETE", `/tags/${id}`),
  activity: (taskId: string) => req<{ events: ActivityItem[] }>("GET", `/tasks/${taskId}/activity`),
  summary: (wid: string, b: { from: string; to: string; spaceId?: string; listId?: string }) => req<PeriodSummary>("POST", `/workspaces/${wid}/summary`, b),
  seen: (wid: string) => req<{ ok: true }>("POST", `/workspaces/${wid}/seen`),
  usage: (wid: string) => req<UsageData>("GET", `/workspaces/${wid}/usage`),
  brief: (wid: string) => req<BriefState>("GET", `/workspaces/${wid}/brief`),
  dashboard: (wid: string, scope?: { listId?: string; spaceId?: string }) =>
    req<DashboardData>("GET", `/workspaces/${wid}/dashboard${scope?.listId ? `?listId=${scope.listId}` : scope?.spaceId ? `?spaceId=${scope.spaceId}` : ""}`),
  guestAccess: (wid: string) => req<{ access: Record<string, string[]> }>("GET", `/workspaces/${wid}/guest-access`),
  setGuestSpaces: (wid: string, userId: string, spaceIds: string[]) => req("PUT", `/workspaces/${wid}/members/${userId}/spaces`, { spaceIds }),
  createAutomation: (listId: string, b: object) => req<{ id: string }>("POST", `/lists/${listId}/automations`, b),
  patchAutomation: (id: string, b: object) => req("PATCH", `/automations/${id}`, b),
  deleteAutomation: (id: string) => req("DELETE", `/automations/${id}`),
  docs: (wid: string) => req<{ docs: DocSummary[] }>("GET", `/workspaces/${wid}/docs`),
  doc: (id: string) => req<{ doc: DocFull }>("GET", `/docs/${id}`),
  createDoc: (spaceId: string, b: { title: string; body: string }) => req<{ id: string; updatedAt: string }>("POST", `/spaces/${spaceId}/docs`, b),
  patchDoc: (id: string, b: { title?: string; body?: string; baseUpdatedAt?: string }) => req<{ updatedAt: string }>("PATCH", `/docs/${id}`, b),
  deleteDoc: (id: string) => req("DELETE", `/docs/${id}`),
  linkDoc: (taskId: string, docId: string) => req("POST", `/tasks/${taskId}/docs`, { docId }),
  unlinkDoc: (taskId: string, docId: string) => req("DELETE", `/tasks/${taskId}/docs/${docId}`),
  templates: (wid: string) => req<{ templates: TemplateInfo[] }>("GET", `/workspaces/${wid}/templates`),
  saveTemplate: (listId: string, name: string) => req<{ id: string; taskCount: number }>("POST", `/lists/${listId}/save-template`, { name }),
  deleteTemplate: (id: string) => req("DELETE", `/templates/${id}`),
  listFromTemplate: (spaceId: string, templateId: string, name: string) => req<{ id: string }>("POST", `/spaces/${spaceId}/lists-from-template`, { templateId, name }),
  addChecklist: (taskId: string, text: string) => req("POST", `/tasks/${taskId}/checklist`, { text }),
  patchChecklist: (id: string, b: object) => req("PATCH", `/checklist/${id}`, b),
  deleteChecklist: (id: string) => req("DELETE", `/checklist/${id}`),
};
