import type { ActivityItem, TimeEntry, ViewConfig, Comment, ListDetail, Member, NotificationItem, SearchResult, SpaceNode, Task, TaskDetail, User, Workspace } from "@team-pm/shared";

const TOKEN_KEY = "teampm.token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event("teampm:signout")); }
    throw new ApiError(res.status, data?.error?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

type AuthResult = { token: string; user: User };

export const api = {
  register: (b: { email: string; name: string; password: string; inviteToken?: string }) => req<AuthResult>("POST", "/auth/register", b),
  login: (b: { email: string; password: string }) => req<AuthResult>("POST", "/auth/login", b),
  changePassword: (b: { currentPassword: string; newPassword: string }) => req("POST", "/me/password", b),
  me: () => req<{ user: User; workspaces: Workspace[] }>("GET", "/me"),
  tree: (wid: string) => req<{ spaces: SpaceNode[] }>("GET", `/workspaces/${wid}/tree`),
  members: (wid: string) => req<{ members: Member[] }>("GET", `/workspaces/${wid}/members`),
  setMemberRole: (wid: string, uid: string, role: string) => req("PATCH", `/workspaces/${wid}/members/${uid}`, { role }),
  removeMember: (wid: string, uid: string) => req("DELETE", `/workspaces/${wid}/members/${uid}`),
  createInvite: (wid: string, role: string) => req<{ token: string }>("POST", `/workspaces/${wid}/invites`, { role }),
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
  myTasks: (wid: string) => req<{ tasks: Task[] }>("GET", `/workspaces/${wid}/my-tasks`),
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
  activity: (taskId: string) => req<{ events: ActivityItem[] }>("GET", `/tasks/${taskId}/activity`),
  addChecklist: (taskId: string, text: string) => req("POST", `/tasks/${taskId}/checklist`, { text }),
  patchChecklist: (id: string, b: object) => req("PATCH", `/checklist/${id}`, b),
  deleteChecklist: (id: string) => req("DELETE", `/checklist/${id}`),
};
