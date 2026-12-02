import Testing
@testable import OxKit

@Suite struct MacEndpointTests {
    @Test func parsesAnAddress() {
        #expect(MacEndpoint("100.101.102.103:8765")?.host == "100.101.102.103")
        #expect(MacEndpoint("100.101.102.103:8765")?.port == 8765)
        #expect(MacEndpoint("fd7a:115c:a1e0::1:8765")?.host == "fd7a:115c:a1e0::1")
        #expect(MacEndpoint("fd7a:115c:a1e0::1:8765")?.port == 8765)
        #expect(MacEndpoint("  mac.tail1234.ts.net : 8765 ")?.address == "mac.tail1234.ts.net:8765")
        #expect(MacEndpoint("MAC.Tail1234.ts.net:8765")?.host == "mac.tail1234.ts.net")
    }

    @Test func rejectsWhatIsNotAnEndpoint() {
        #expect(MacEndpoint(":8765") == nil)
        #expect(MacEndpoint("100.101.102.103:0") == nil)
        #expect(MacEndpoint("100.101.102.103:70000") == nil)
        #expect(MacEndpoint("100.101.102.103") == nil)
        #expect(MacEndpoint("https://example.com") == nil)
    }

    @Test func aCodeHoldsAnIPAddressAndAPort() {
        #expect(MacEndpoint(code: "100.101.102.103:8765")?.address == "100.101.102.103:8765")
        #expect(MacEndpoint(code: "fd7a:115c:a1e0::1:8765")?.address == "fd7a:115c:a1e0::1:8765")
    }

    @Test func aCodeHoldingAnythingElseIsRejected() {
        for text in [
            "Room: 204", "Order #: 1234", "tel:911", "https://example.com:8443", "mac.tailnet.ts.net:8765",
            "100.101.102.103", "100.101.102.103:0", "100.101.102.103:70000", "100.101.102.103: 8765",
        ] {
            #expect(MacEndpoint(code: text) == nil, "\(text)")
        }
    }

    @Test func anAddressRoundTrips() {
        for address in ["100.101.102.103:8765", "fd7a:115c:a1e0::1:8765"] {
            #expect(MacEndpoint(MacEndpoint(address)!.address) == MacEndpoint(address))
        }
    }

    @Test func aListenerPicksIPv4WhicheverOrderOxdListsIt() {
        let v4 = "100.101.102.103", v6 = "fd7a:115c:a1e0::1"
        #expect(IPhoneListener(port: 8765, addresses: [v4, v6]).endpoint?.address == "\(v4):8765")
        #expect(IPhoneListener(port: 8765, addresses: [v6, v4]).endpoint?.address == "\(v4):8765")
    }

    @Test func aListenerFallsBackToIPv6() {
        #expect(IPhoneListener(port: 8765, addresses: ["fd7a:115c:a1e0::1"]).endpoint?.address == "fd7a:115c:a1e0::1:8765")
    }

    @Test func aListenerWithoutAPortOrAnAddressHasNoEndpoint() {
        #expect(IPhoneListener(port: nil, addresses: ["100.101.102.103"]).endpoint == nil)
        #expect(IPhoneListener(port: 8765, addresses: []).endpoint == nil)
    }
}
