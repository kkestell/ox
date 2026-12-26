import Testing
@testable import OxKit

@Suite struct ApprovalDraftTests {
    @Test func onlyAReplyOfMoreThanWhitespaceIsAReason() {
        var draft = ApprovalDraft()
        #expect(!draft.replied)
        draft.reply = "   "
        #expect(!draft.replied && draft.reason == "")
        draft.reply = " Use rg. "
        #expect(draft.replied && draft.reason == "Use rg.")
    }
}
