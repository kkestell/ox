//! Exercise images sent to a real daemon, with scripted agents.

mod common;

use std::fs;

use ur_protocol::{ApprovalMode, Attachments, Item, RequestBody, ResponseBody};

use common::{Client, received, request, roots, scripted, started, starting};

/// The start of a PNG file, in base64.
const PNG: &str = "iVBORw0KGgo=";

#[test]
fn an_image_reaches_the_agent_and_whoever_opens_the_conversation() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    for (harness, folder, file) in [("ur", "one", "images"), ("claude", "two", "received")] {
        let mut start = starting(&paths, folder, harness, &[], ApprovalMode::Yolo, "look");
        let RequestBody::StartSession { images, .. } = &mut start else {
            unreachable!()
        };
        *images = Attachments::try_from(vec![PNG.to_owned()]).unwrap();
        let session = started(request(&paths, start));
        received(&paths, folder, 1);
        let agent = fs::read_to_string(paths.state().join(folder).join(file)).unwrap();
        assert!(agent.contains(PNG), "{agent}");

        let mut watch = Client::new(&paths);
        watch.send(1, RequestBody::OpenConversation { session });
        let ResponseBody::Item {
            item: Item::Message(message),
            ..
        } = watch.reply(1)
        else {
            panic!("the conversation does not begin with the prompt")
        };
        let [image] = &*message.images else {
            panic!("{message:?}")
        };
        let image = image.id.clone();
        let data = PNG.into();
        assert_eq!(
            request(&paths, RequestBody::ReadImage { image }),
            ResponseBody::Image { data }
        );
    }
    let image = "unknown".into();
    let reply = request(&paths, RequestBody::ReadImage { image });
    assert!(matches!(reply, ResponseBody::Error { .. }), "{reply:?}");
}
