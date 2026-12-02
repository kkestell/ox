import Foundation
import Testing
@testable import OxKit

@Suite struct ChatTests {
    @Test func takeMovesTheDraftToOutgoing() {
        var chat = Chat()
        var draft = "Hello."
        let attached = image()
        chat.images = [attached]
        let prompt = chat.take(&draft, id: "m")
        #expect(prompt == Outgoing(id: "m", text: "Hello.", images: [attached]))
        #expect(chat.outgoing == prompt)
        #expect(draft == "")
        #expect(chat.images.isEmpty)
    }

    @Test func restorePutsTheTextAheadOfWhatWasTypedSince() {
        var chat = Chat()
        var draft = "First."
        let first = image()
        chat.images = [first]
        _ = chat.take(&draft, id: "m")
        draft = "Second."
        let second = image()
        chat.images = [second]
        chat.restore(&draft)
        #expect(draft == "First.\nSecond.")
        #expect(chat.images == [first, second])
        #expect(chat.outgoing == nil)
        chat.restore(&draft)
        #expect(draft == "First.\nSecond.")
        #expect(chat.images == [first, second])
    }

    @Test func restoreWithoutNewTextIsTheOriginal() {
        var chat = Chat()
        var draft = "Only."
        _ = chat.take(&draft, id: "m")
        chat.restore(&draft)
        #expect(draft == "Only.")
    }

    @Test(arguments: ["", " ", "\n\t ", "\u{00A0}"])
    func blankDraftsAreNotSendable(_ draft: String) {
        #expect(!Chat().sendable(draft))
    }

    @Test func textIsSendable() {
        #expect(Chat().sendable(" a "))
    }

    @Test func imagesWithBlankTextAreSendable() {
        var chat = Chat()
        chat.images = [image()]
        #expect(chat.sendable(" \n"))
    }

    @Test func attachTakesTheFourImageTypesUpTo10MiB() throws {
        let signatures = [
            png, Data([0xFF, 0xD8, 0xFF, 0xE0]), Data("GIF87a".utf8), Data("GIF89a".utf8),
            Data("RIFF\u{0}\u{1}\u{2}\u{3}WEBPVP8 ".utf8),
        ]
        let attached = try attach(signatures, to: [image()]).get()
        #expect(attached.count == 6)
        for refused in [Data("hello".utf8), Data("RIFF....WAVEfmt ".utf8), Data(png.dropLast()), Data()] {
            #expect(attach(signatures + [refused], to: []) == .failure(.notImages), "\(refused as NSData)")
        }
        let half = png + Data(count: 5 << 20)
        #expect(try attach([half], to: []).get().count == 1)
        #expect(attach([half, half], to: []) == .failure(AttachError("images are larger than 10 MiB")))
        let first = try attach([half], to: []).get()
        #expect(attach([half], to: first) == .failure(AttachError("images are larger than 10 MiB")))
        #expect(try attach([png + Data(count: 10 << 20 - png.count)], to: []).get().count == 1, "exactly 10 MiB")
    }

    @Test func reconcileKeepsClearsAndRestores() {
        func pending() -> Chat {
            var chat = Chat()
            var draft = "Go."
            _ = chat.take(&draft, id: "m")
            return chat
        }
        var draft = ""
        var queued = pending()
        queued.reconcile(queued: ["m"], taken: [], draft: &draft)
        #expect(queued.outgoing?.id == "m")
        var taken = pending()
        taken.reconcile(queued: [], taken: ["m"], draft: &draft)
        #expect(taken.outgoing == nil)
        #expect(draft == "")
        var dropped = pending()
        dropped.reconcile(queued: ["other"], taken: ["other"], draft: &draft)
        #expect(dropped.outgoing == nil)
        #expect(draft == "Go.")
    }

    @Test func pastesTakeFilesThenTextThenImages() {
        let text = "public.utf8-plain-text"
        #expect(pasteContent([["public.file-url", text]]) == .files, "Finder names copied files as text too")
        #expect(pasteContent([[text, "public.tiff", "com.apple.flat-rtfd"]]) == .text, "copied cells with a picture")
        #expect(pasteContent([[text]]) == .text)
        #expect(pasteContent([["public.url"]]) == .text)
        #expect(pasteContent([]) == .text)
        #expect(pasteContent([["public.png"]]) == .images(["public.png"]), "a screenshot")
        #expect(pasteContent([["public.tiff", "public.url"]]) == .images(["public.tiff"]), "a copied web image")
        #expect(pasteContent([["public.tiff", "public.jpeg"], ["public.url"], ["com.compuserve.gif"]])
            == .images(["public.jpeg", nil, "com.compuserve.gif"]), "each item's first type in order")
    }

    @Test func idsAreBase58OfEightBytes() {
        // Each leading zero byte is a "1", as internal/server/id.go writes it.
        #expect(encodeID(0) == "11111111")
        #expect(encodeID(57) == "1111111z")
        #expect(encodeID(58) == "111111121")
        #expect(encodeID(1 << 48).hasPrefix("1"))
        #expect(!encodeID(1 << 56).hasPrefix("1"))
        let alphabet = Set("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")
        for _ in 0..<100 {
            let id = newID()
            #expect(id.count <= 11 && id.allSatisfy(alphabet.contains))
        }
    }
}
