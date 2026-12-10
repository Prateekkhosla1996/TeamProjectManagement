import { describe, expect, it } from "vitest";
import { buildInviteEmail } from "../src/email";

const base = { recipientName: "Ned", inviterName: "Ada", workspaceName: "Ops", role: "member", link: "https://pm.example/invite/abc", hasAccount: false, days: 7 };

describe("buildInviteEmail", () => {
  it("says who added them, where, and as what", () => {
    const m = buildInviteEmail(base);
    expect(m.subject).toBe("Ada added you to Ops on Team PM");
    expect(m.text).toContain("Hi Ned,");
    expect(m.text).toContain("as a member");
    expect(m.text).toContain("https://pm.example/invite/abc");
    expect(m.text).toContain("expires in 7 days");
  });
  it("uses the right article for admins and guests", () => {
    expect(buildInviteEmail({ ...base, role: "admin" }).text).toContain("as an admin");
    expect(buildInviteEmail({ ...base, role: "guest" }).text).toContain("as a guest");
  });
  it("tells people who already have an account to sign in", () => {
    const m = buildInviteEmail({ ...base, hasAccount: true });
    expect(m.text).toContain("Sign in with your usual email");
    expect(m.text).not.toContain("expires");
  });
  it("greets without a name when none was given", () => {
    expect(buildInviteEmail({ ...base, recipientName: null }).text.startsWith("Hi,")).toBe(true);
  });
  it("escapes names in the HTML", () => {
    const m = buildInviteEmail({ ...base, inviterName: "<script>x</script>", workspaceName: "A & <b>B</b>" });
    expect(m.html).not.toContain("<script>");
    expect(m.html).not.toContain("<b>B</b>");
    expect(m.html).toContain("&lt;script&gt;");
  });
});
