import { describe, expect, it } from "vitest";
import { normalizeEndpointAddress } from "@swarm-voice/contracts";

describe("normalizeEndpointAddress", () => {
  it("normalizes formatted phone numbers to E.164", () => {
    expect(normalizeEndpointAddress("+1 (510) 867-5309")).toEqual({
      kind: "phone",
      address: "+15108675309",
    });
    expect(normalizeEndpointAddress("510.867.5309")).toEqual({
      kind: "phone",
      address: "+5108675309",
    });
  });

  it("adds the missing plus for a bare country-code number", () => {
    expect(normalizeEndpointAddress("15108675309")).toEqual({
      kind: "phone",
      address: "+15108675309",
    });
  });

  it("canonicalizes SIP URIs and drops transport parameters", () => {
    expect(
      normalizeEndpointAddress("sip:Dispatcher@PBX.Example.com;transport=tls"),
    ).toEqual({
      kind: "sip",
      address: "sip:dispatcher@pbx.example.com",
    });
    expect(normalizeEndpointAddress("<sip:dispatcher@pbx.example.com:5061>")).toEqual({
      kind: "sip",
      address: "sip:dispatcher@pbx.example.com:5061",
    });
  });

  it("rejects sips, malformed SIP, and non-addresses", () => {
    expect(normalizeEndpointAddress("sips:dispatcher@pbx.example.com")).toBeNull();
    expect(normalizeEndpointAddress("sip:no-host")).toBeNull();
    expect(normalizeEndpointAddress("not-a-number")).toBeNull();
    expect(normalizeEndpointAddress("")).toBeNull();
  });
});
