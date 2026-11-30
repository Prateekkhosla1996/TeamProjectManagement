import { z } from "zod";

export const ROLES = ["owner", "admin", "member", "guest"] as const;
export type Role = (typeof ROLES)[number];

export const PRIORITIES = ["none", "low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUS_CATEGORIES = ["todo", "active", "done"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export const DEFAULT_STATUSES: { name: string; category: StatusCategory; color: string }[] = [
  { name: "To Do", category: "todo", color: "#94a3b8" },
  { name: "In Progress", category: "active", color: "#3b82f6" },
  { name: "Review", category: "active", color: "#f59e0b" },
  { name: "Done", category: "done", color: "#22c55e" },
];

// ---------- request schemas ----------
const email = z.string().trim().toLowerCase().email().max(200);

export const registerSchema = z.object({
  email,
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(200),
  inviteToken: z.string().optional(),
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8).max(200),
});
export const MAX_LIST_TASKS = 2000;
export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

export const createInviteSchema = z.object({ role: z.enum(["admin", "member", "guest"]).default("member") });
export const updateMemberSchema = z.object({ role: z.enum(ROLES) });

export const nameSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color: z.string().max(20).optional(),
});
export const patchNameSchema = nameSchema.partial().extend({ archived: z.boolean().optional(), position: z.number().optional() });

export const createStatusSchema = z.object({
  name: z.string().trim().min(1).max(50),
  category: z.enum(STATUS_CATEGORIES).default("active"),
  color: z.string().max(20).default("#94a3b8"),
});
export const patchStatusSchema = createStatusSchema.partial().extend({ position: z.number().optional() });

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(300),
  statusId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueDate: dateStr.optional(),
  assigneeIds: z.array(z.string()).max(20).optional(),
});
export const patchTaskSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(20000).optional(),
  statusId: z.string().optional(),
  priority: z.enum(PRIORITIES).optional(),
  startDate: dateStr.optional(),
  dueDate: dateStr.optional(),
  assigneeIds: z.array(z.string()).max(20).optional(),
  listId: z.string().optional(),
  position: z.number().optional(),
});

export const checklistItemSchema = z.object({ text: z.string().trim().min(1).max(300) });
export const patchChecklistItemSchema = z.object({
  text: z.string().trim().min(1).max(300).optional(),
  done: z.boolean().optional(),
});

export const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  mentionIds: z.array(z.string()).max(20).optional(),
});
export const patchCommentSchema = z.object({ body: z.string().trim().min(1).max(5000) });

export const NOTIFICATION_TYPES = ["assigned", "mentioned", "comment", "due_soon", "overdue"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

// ---------- response types ----------
export interface Comment { id: string; taskId: string; authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null }
export interface NotificationItem {
  id: string; type: NotificationType; taskId: string; taskTitle: string; listId: string;
  actorName: string | null; createdAt: string; read: boolean;
}
export interface SearchResult { type: "task" | "comment"; taskId: string; listId: string; title: string; snippet: string }
export interface User { id: string; email: string; name: string }
export interface Workspace { id: string; name: string; role: Role }
export interface Member { userId: string; name: string; email: string; role: Role }
export interface Status { id: string; listId: string; name: string; category: StatusCategory; color: string; position: number }
export interface ListInfo { id: string; spaceId: string; name: string; position: number }
export interface SpaceNode { id: string; name: string; color: string; position: number; lists: ListInfo[] }
export interface ChecklistItem { id: string; taskId: string; text: string; done: boolean; position: number }
export interface Task {
  id: string;
  listId: string;
  parentId: string | null;
  title: string;
  description: string;
  statusId: string;
  priority: Priority;
  startDate: string | null;
  dueDate: string | null;
  position: number;
  assigneeIds: string[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  subtaskCount: number;
  subtaskDone: number;
}
export interface ListDetail { list: ListInfo & { workspaceId: string }; statuses: Status[]; tasks: Task[]; truncated?: boolean; total?: number }
export interface TaskDetail { task: Task; checklist: ChecklistItem[]; subtasks: Task[] }
