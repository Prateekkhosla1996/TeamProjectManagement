import { describe, expect, it } from "vitest";
import { domainPolicyMessage, emailDomainAllowed, parseAllowedDomains } from "@team-pm/shared";

const allowed = parseAllowedDomains("netcomlearning.com");

describe("parseAllowedDomains", () => {
  it("normalises a comma list", () => {
    expect(parseAllowedDomains(" NetcomLearning.com, @Other.org ,, ")).toEqual(["netcomlearning.com", "other.org"]);
  });
  it("treats empty or missing as no restriction", () => {
    expect(parseAllowedDomains("")).toEqual([]);
    expect(parseAllowedDomains(undefined)).toEqual([]);
    expect(emailDomainAllowed("anyone@example.com", [])).toBe(true);
  });
});

describe("emailDomainAllowed", () => {
  it("accepts the exact domain, any case", () => {
    expect(emailDomainAllowed("jane@netcomlearning.com", allowed)).toBe(true);
    expect(emailDomainAllowed("Jane.Doe+team@NetcomLearning.COM", allowed)).toBe(true);
  });
  it("rejects other domains", () => {
    expect(emailDomainAllowed("jane@gmail.com", allowed)).toBe(false);
    expect(emailDomainAllowed("jane@netcomlearning.org", allowed)).toBe(false);
  });
  it("rejects look-alikes and sub-domains", () => {
    for (const e of ["jane@netcomlearning.com.evil.io", "jane@evilnetcomlearning.com", "jane@mail.netcomlearning.com", "jane@netcomlearning.com.", "netcomlearning.com@gmail.com"]) {
      expect(emailDomainAllowed(e, allowed)).toBe(false);
    }
  });
  it("rejects malformed addresses", () => {
    for (const e of ["", "netcomlearning.com", "@netcomlearning.com", "jane"]) expect(emailDomainAllowed(e, allowed)).toBe(false);
  });
  it("uses the last @ so a quoted local part cannot fool it", () => {
    expect(emailDomainAllowed('"a@netcomlearning.com"@evil.io', allowed)).toBe(false);
    expect(emailDomainAllowed('"a@evil.io"@netcomlearning.com', allowed)).toBe(true);
  });
  it("supports several domains", () => {
    const two = parseAllowedDomains("a.com,b.com");
    expect(emailDomainAllowed("x@b.com", two)).toBe(true);
    expect(emailDomainAllowed("x@c.com", two)).toBe(false);
  });
});

describe("domainPolicyMessage", () => {
  it("names the allowed domains", () => {
    expect(domainPolicyMessage(allowed)).toBe("Only @netcomlearning.com email addresses can use this app.");
    expect(domainPolicyMessage(parseAllowedDomains("a.com,b.com"))).toBe("Only @a.com or @b.com email addresses can use this app.");
  });
});
