import Testing
@testable import OxKit

@Suite struct ChatTests {
    @Test func takeMovesTheDraftToOutgoing() {
        var chat = Chat()
        chat.draft = "Hello."
        let prompt = chat.take(id: "m")
        #expect(prompt == Outgoing(id: "m", text: "Hello."))
        #expect(chat.outgoing == prompt)
        #expect(chat.draft == "")
    }

    @Test func restorePutsTheTextAheadOfWhatWasTypedSince() {
        var chat = Chat()
        chat.draft = "First."
        _ = chat.take(id: "m")
        chat.draft = "Second."
        chat.restore()
        #expect(chat.draft == "First.\nSecond.")
        #expect(chat.outgoing == nil)
        chat.restore()
        #expect(chat.draft == "First.\nSecond.")
    }

    @Test func restoreWithoutNewTextIsTheOriginal() {
        var chat = Chat()
        chat.draft = "Only."
        _ = chat.take(id: "m")
        chat.restore()
        #expect(chat.draft == "Only.")
    }

    @Test(arguments: ["", " ", "\n\t ", "\u{00A0}"])
    func blankDraftsAreNotSendable(_ draft: String) {
        var chat = Chat()
        chat.draft = draft
        #expect(!chat.sendable)
    }

    @Test func textIsSendable() {
        var chat = Chat()
        chat.draft = " a "
        #expect(chat.sendable)
    }

    @Test func reconcileKeepsClearsAndRestores() {
        func pending() -> Chat {
            var chat = Chat()
            chat.draft = "Go."
            _ = chat.take(id: "m")
            return chat
        }
        var queued = pending()
        queued.reconcile(queued: ["m"], taken: [])
        #expect(queued.outgoing?.id == "m")
        var taken = pending()
        taken.reconcile(queued: [], taken: ["m"])
        #expect(taken.outgoing == nil)
        #expect(taken.draft == "")
        var dropped = pending()
        dropped.reconcile(queued: ["other"], taken: ["other"])
        #expect(dropped.outgoing == nil)
        #expect(dropped.draft == "Go.")
    }

    @Test func messageIDsAreBase58OfEightBytes() {
        // Each leading zero byte is a "1", as internal/server/id.go writes it.
        #expect(encodeMessageID(0) == "11111111")
        #expect(encodeMessageID(57) == "1111111z")
        #expect(encodeMessageID(58) == "111111121")
        #expect(encodeMessageID(1 << 48).hasPrefix("1"))
        #expect(!encodeMessageID(1 << 56).hasPrefix("1"))
        let alphabet = Set("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")
        for _ in 0..<100 {
            let id = newMessageID()
            #expect(id.count <= 11 && id.allSatisfy(alphabet.contains))
        }
    }
}
