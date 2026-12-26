//! Exercise how clients browse folders and files through a real daemon.

mod common;

use std::fs;

use ox_protocol::{FilesRequest, FolderEntry, RequestBody, ResponseBody};

use common::{request, roots, scripted};

#[test]
fn a_client_lists_a_folder_and_reads_its_files() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let folder = paths.state().join("browsed");
    fs::create_dir(&folder).unwrap();
    let list = || {
        RequestBody::Files(FilesRequest::List {
            path: folder.display().to_string(),
        })
    };
    let read = |name: &str| {
        RequestBody::Files(FilesRequest::Read {
            path: folder.join(name).display().to_string(),
        })
    };

    fs::write(folder.join("a.txt"), "red\n").unwrap();
    let entry = FolderEntry {
        name: "a.txt".into(),
        folder: false,
    };
    let entries = vec![entry];
    assert_eq!(request(&paths, list()), ResponseBody::Folder { entries });
    let text = "red\n".into();
    assert_eq!(request(&paths, read("a.txt")), ResponseBody::Text { text });
    fs::write(folder.join("a.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    let data = "iVBORw0KGgo=".into();
    assert_eq!(request(&paths, read("a.png")), ResponseBody::Image { data });
    let missing = request(&paths, read("missing"));
    assert!(matches!(missing, ResponseBody::Error { .. }), "{missing:?}");
}
