import { describe, expect, it } from "vitest";
import { parseHostname, parseIp, parseLookupTarget } from "@/lib/network/handler";

describe("parseIp", () => {
	it("validates dotted-quad IPv4 and canonicalizes IPv6", () => {
		expect(parseIp("1.1.1.1")).toBe("1.1.1.1");
		expect(parseIp("255.255.255.255")).toBe("255.255.255.255");
		expect(parseIp("256.1.1.1")).toBeNull();
		expect(parseIp("1.1")).toBeNull();
		expect(parseIp("1.1.1")).toBeNull();
		expect(parseIp("01.1.1.1")).toBeNull();

		expect(parseIp("2606:4700:4700:0:0:0:0:1111")).toBe("2606:4700:4700::1111");
		expect(parseIp("2606:4700::1111")).toBe("2606:4700::1111");
		expect(parseIp("::1")).toBe("::1");
		expect(parseIp("::ffff:1.1.1.1")).not.toBeNull();
		expect(parseIp("2606:4700::1111::2")).toBeNull();
		expect(parseIp("gggg::1")).toBeNull();
	});
});

describe("parseHostname & parseLookupTarget", () => {
	it("normalizes multi-label hostnames and rejects invalid labels or numeric TLDs", () => {
		expect(parseHostname("GitHub.COM.")).toBe("github.com");
		expect(parseHostname("localhost")).toBeNull();
		expect(parseHostname("1.2.3.999")).toBeNull();
		expect(parseHostname("exa_mple.com")).toBeNull();
		expect(parseHostname("-example.com")).toBeNull();
		expect(parseHostname("example-.com")).toBeNull();
	});

	it("dispatches IP over hostname and rejects undecoded or blank targets", () => {
		expect(parseLookupTarget("1.1.1.1")).toEqual({ kind: "ip", ip: "1.1.1.1" });
		expect(parseLookupTarget("github.com")).toEqual({ kind: "hostname", hostname: "github.com" });
		expect(parseLookupTarget("2606:4700:4700:0:0:0:0:1111")).toEqual({
			kind: "ip",
			ip: "2606:4700:4700::1111",
		});
		expect(parseLookupTarget("2606%3A4700%3A%3A1111")).toBeNull();
		expect(parseLookupTarget("not a host")).toBeNull();
		expect(parseLookupTarget("")).toBeNull();
	});
});
