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

    @Test func anAddressRoundTrips() {
        for address in ["100.101.102.103:8765", "fd7a:115c:a1e0::1:8765"] {
            #expect(MacEndpoint(MacEndpoint(address)!.address) == MacEndpoint(address))
        }
    }
}
