import { describe, expect, it } from "vitest";
import { groupsFor } from "../src/live";

describe("groupsFor", () => {
  it("ignores reads", () => {
    expect(groupsFor("GET", "/api/tasks/1")).toEqual([]);
    expect(groupsFor("HEAD", "/api/lists/1")).toEqual([]);
  });
  it("ignores personal and credential endpoints", () => {
    expect(groupsFor("POST", "/api/auth/login")).toEqual([]);
    expect(groupsFor("PUT", "/api/me/email")).toEqual([]);
    expect(groupsFor("POST", "/api/me/password")).toEqual([]);
    expect(groupsFor("POST", "/api/workspaces/w1/notifications/read")).toEqual([]);
    expect(groupsFor("POST", "/api/lists/1/save-template")).toEqual([]);
    expect(groupsFor("POST", "/api/workspaces/w1/summary")).toEqual([]);
  });
  it("task and list-content writes refresh content", () => {
    expect(groupsFor("PATCH", "/api/tasks/1")).toEqual(["content"]);
    expect(groupsFor("POST", "/api/lists/1/tasks")).toEqual(["content"]);
    expect(groupsFor("POST", "/api/tasks/1/comments")).toEqual(["content"]);
    expect(groupsFor("DELETE", "/api/attachments/9")).toEqual(["content"]);
    expect(groupsFor("PUT", "/api/tasks/1/fields/2")).toEqual(["content"]);
    expect(groupsFor("POST", "/api/tasks/1/time/start")).toEqual(["content"]);
  });
  it("spaces and lists also refresh the sidebar", () => {
    expect(groupsFor("POST", "/api/spaces/1/lists")).toEqual(["tree", "content"]);
    expect(groupsFor("POST", "/api/workspaces/w/spaces")).toEqual(["tree", "content"]);
    expect(groupsFor("PATCH", "/api/lists/1")).toEqual(["tree", "content"]);
    expect(groupsFor("POST", "/api/spaces/1/lists-from-template")).toEqual(["tree", "content"]);
  });
  it("member and invite changes refresh the member list", () => {
    expect(groupsFor("PATCH", "/api/workspaces/w/members/u")).toEqual(["members"]);
    expect(groupsFor("PUT", "/api/workspaces/w/members/u/spaces")).toEqual(["members"]);
    expect(groupsFor("POST", "/api/workspaces/w/invites")).toEqual(["members"]);
    expect(groupsFor("POST", "/api/workspaces/w/departments/move")).toEqual(["members"]);
  });
  it("docs are their own group; task links touch both", () => {
    expect(groupsFor("PATCH", "/api/docs/1")).toEqual(["docs"]);
    expect(groupsFor("POST", "/api/spaces/1/docs")).toEqual(["docs"]);
    expect(groupsFor("POST", "/api/tasks/1/docs")).toEqual(["content", "docs"]);
  });

  it("only tag changes refresh the tag list; ordinary edits never refresh tags or the inbox", () => {
    expect(groupsFor("POST", "/api/workspaces/1/tags")).toEqual(["tags", "content"]);
    expect(groupsFor("PATCH", "/api/tags/1")).toEqual(["tags", "content"]);
    expect(groupsFor("DELETE", "/api/tags/1")).toEqual(["tags", "content"]);
    for (const [m, path] of [["PATCH", "/api/tasks/1"], ["POST", "/api/lists/1/tasks"], ["POST", "/api/tasks/1/comments"]])
      expect(groupsFor(m, path)).not.toEqual(expect.arrayContaining(["tags"]));
    expect(groupsFor("PATCH", "/api/tasks/1")).not.toContain("inbox"); // added by the server only when the write notified someone
  });
});
