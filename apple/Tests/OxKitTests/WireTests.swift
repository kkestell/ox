import Foundation
import Testing
@testable import OxKit

// Requests and responses that OxdTests doesn't see a real oxd take and send.
@Suite struct WireTests {
    @Test func aSessionsStateSaysWhyItsAgentEnded() {
        func state(_ json: Any) -> Session.State { decoded(sessionFields(1, json), as: Session.self).state }
        #expect(state(working) == .working(1))
        #expect(state(["Interrupting": 2]) == .interrupting(2))
        #expect(state(parked) == .stopped(failure: nil))
        #expect(state(["Stopped": "Interrupted"]) == .stopped(failure: nil))
        #expect(state(["Stopped": ["Failed": "No model."]]) == .stopped(failure: "No model."))
        #expect(state(["Stopped": ["Exited": ["code": 7]]]) == .stopped(failure: "The agent exited with code 7."))
        #expect(state(["Stopped": ["Exited": ["signal": 9]]]) == .stopped(failure: "The agent was ended by signal 9."))
    }

    @Test func aDenialCarriesItsReason() throws {
        func decision(_ request: Request) throws -> Any? {
            try json(String(decoding: request.line(id: RequestID(value: 7)), as: UTF8.self))["decision"]
        }
        #expect(try decision(.allow(session: "1", approval: "a")) as? String == "allow")
        #expect(try decision(.deny(session: "1", approval: "a", reason: "No.")) as? [String: [String: String]] == ["deny": ["reason": "No."]])
    }

    @Test func aMalformedLineThrows() {
        for line in ["{", #"{"id":1}"#, #"{"id":1,"type":"unheard_of"}"#] {
            #expect(throws: (any Error).self) {
                try JSONDecoder().decode(ResponseLine.self, from: Data(line.utf8))
            }
        }
    }

    @Test func jsonValueRoundTrips() throws {
        let text = #"{"a":[1,2.5,true,null,"x",{"b":[]}],"c":{"d":12345678901234567890}}"#
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
        let again = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
        #expect(again == value)
        #expect(String(decoding: try JSONEncoder().encode(value), as: UTF8.self).contains("12345678901234567890"))
    }

    @Test(arguments: [("1e200", 1e200), ("1.5e-300", 1.5e-300)])
    func numbersOutsideDecimalsRangeRoundTrip(text: String, number: Double) throws {
        let value = try JSONDecoder().decode(JSONValue.self, from: Data("[\(text)]".utf8))
        #expect(value == .array([.double(number)]))
        #expect(try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value)) == value)
    }
}
