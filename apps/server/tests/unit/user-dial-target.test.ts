import { describe, expect, it } from "vitest";
import { PolicyViolationError } from "../../src/infra/errors.js";
import { resolveUserDialTarget } from "../../src/infra/twilio/user-dial-target.js";

describe("resolveUserDialTarget", () => {
  it("dials phone endpoints as E.164", () => {
    expect(resolveUserDialTarget("+1 (510) 867-5309")).toBe("+15108675309");
  });

  it("dials SIP endpoints through the trunk URI", () => {
    expect(resolveUserDialTarget("sip:Dispatcher@PBX.Example.com")).toBe(
      "sip:dispatcher@pbx.example.com",
    );
  });

  it("rejects an unnormalizable address before dialing", () => {
    expect(() => resolveUserDialTarget("not-an-address")).toThrow(
      PolicyViolationError,
    );
  });
});
